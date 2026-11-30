import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { analyze, compareArchitectures, monteCarlo, parseArchitectureYaml, review, type ArchitectureSpec, type CompareResult, type MonteCarloResult } from "@preflight/core";
import { createToolContext, runTool, SPEC_FORMAT, summarizeToolResult, toolDescriptions, toolSchemas, type ToolName } from "./tools";

/** Default model: the most capable generally available Claude model for long, tool-heavy reasoning. */
export const DEFAULT_MODEL = "claude-opus-5-5";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type ArchitectEvent =
  | { type: "status"; message: string }
  | { type: "text"; text: string }
  | { type: "tool_call"; name: string; summary: string }
  | { type: "tool_result"; name: string; ok: boolean; summary: string }
  | { type: "turn"; iteration: number; inputTokens: number; outputTokens: number }
  | { type: "done"; result: DesignResult }
  | { type: "error"; message: string };

export interface ArchitectOptions {
  /** Inject a client (tests pass one with a fake `fetch`). Defaults to `new Anthropic()` (ANTHROPIC_API_KEY or `ant auth login`). */
  client?: Anthropic;
  model?: string;
  effort?: Effort;
  maxIterations?: number;
  /** Monte Carlo runs per simulate call. */
  runs?: number;
  /** Server-side refusal fallbacks (on by default). */
  fallbacks?: boolean;
  onEvent?: (e: ArchitectEvent) => void;
  signal?: AbortSignal;
}

export interface DesignCandidate {
  name: string;
  summary: string;
  rationale: string;
  specYaml: string;
  spec: ArchitectureSpec;
  monthlyCost: number;
  costRange?: [number, number];
  maxRho: number;
  sloPassRates: Record<string, number>;
  reviewScore: number;
}

export interface DesignResult {
  requirements: string;
  candidates: DesignCandidate[];
  recommended: string;
  assumptions: string[];
  adr: string;
  comparison: CompareResult;
  finalText: string;
  iterations: number;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
  model: string;
}

const SYSTEM_PROMPT = `You are Preflight's principal data-platform architect. You design data architectures and prove them with Preflight's simulator before anyone builds them.

How you work:
1. Read the requirements. Identify sources and volumes, latency/freshness/deadline targets, data classes and residency (GDPR), cloud and tooling constraints, and the budget. When something is missing, make a reasonable, explicit assumption instead of stopping to ask; every assumption goes into the ADR.
2. Call list_component_types once. Use only those component types and parameters.
3. Draft two or three genuinely different candidates (for example managed streaming vs serverless vs batch-first, or two warehouse strategies). Each is a complete Preflight spec that encodes the requirements as SLOs (latency, freshness, deadline, data_loss, cost) and includes at least one stress scenario (a traffic spike) and one failure scenario (an outage of the most critical component).
4. For every candidate: validate_architecture, analyze_architecture, review_architecture (apply the fixes that make sense), optimize_architecture, then simulate_architecture on the stress scenario. Iterate until its SLOs pass in at least 90% of Monte Carlo runs, or until you can explain why they cannot.
5. Call submit_design once with every candidate's final spec, your recommendation and an ADR in Markdown: context, decision, alternatives compared with the numbers from your simulations (cost ranges, SLO pass rates), risks, and the assumptions to validate (which parameters to calibrate first).

Rules:
- Every number you state comes from a tool result in this session. Never estimate capacity, latency or cost yourself.
- Prefer the simplest design that meets the SLOs.
- When personal data is involved, set data.classification and data.residency on sources, keep processing in-region, and mask before external processors and dashboards.
- Keep specs valid YAML and re-validate after every edit. When a tool returns ERROR, fix the cause and retry.
- After submit_design returns SUBMITTED, reply to the user in at most three sentences and stop.

${SPEC_FORMAT}`;

const submitSchema = z.object({
  candidates: z
    .array(
      z.object({
        name: z.string().describe("Short name, e.g. managed-streaming"),
        summary: z.string().describe("One sentence"),
        rationale: z.string().describe("Why this design, with numbers from the simulations"),
        spec_yaml: z.string().describe("Final, validated spec"),
      }),
    )
    .min(1)
    .max(4),
  recommended: z.string().describe("Name of the recommended candidate"),
  assumptions: z.array(z.string()).describe("Assumptions made about missing requirements"),
  adr_markdown: z.string().describe("Architecture decision record in Markdown"),
});

type Submission = z.infer<typeof submitSchema>;

class TruncatedToolInput extends Error {}

function describeCall(name: string, input: Record<string, unknown>): string {
  const spec = typeof input.spec_yaml === "string" ? /name:\s*([^\n]+)/.exec(input.spec_yaml)?.[1]?.trim() : undefined;
  const extra = [input.scenario && `scenario ${String(input.scenario)}`, input.runs && `${String(input.runs)} runs`, input.type && String(input.type), input.component && String(input.component)].filter(Boolean).join(", ");
  return `${name.replace(/_/g, " ")}${spec ? ` "${spec}"` : ""}${extra ? ` (${extra})` : ""}`;
}

/**
 * Designs 2-3 candidate architectures for the requirements, verifies each with the simulator through tools,
 * and returns them ranked with an ADR. The model proposes; Preflight's simulator judges.
 */
export async function designArchitecture(requirements: string, opts: ArchitectOptions = {}): Promise<DesignResult> {
  const client = opts.client ?? new Anthropic();
  const model = opts.model ?? DEFAULT_MODEL;
  const emit = opts.onEvent ?? (() => {});
  const ctx = createToolContext(opts.runs ?? 12);
  let submission: Submission | undefined;

  const names = Object.keys(toolSchemas) as ToolName[];
  const tools = names.map((name) =>
    betaZodTool({
      name,
      description: toolDescriptions[name],
      inputSchema: toolSchemas[name],
      eager_input_streaming: true,
      run: async (input: Record<string, unknown>) => {
        emit({ type: "tool_call", name, summary: describeCall(name, input) });
        const out = await runTool(ctx, name, input);
        emit({ type: "tool_result", name, ok: !out.startsWith("ERROR"), summary: summarizeToolResult(out) });
        return out;
      },
    }),
  );
  const submit = betaZodTool({
    name: "submit_design",
    description: "Submit the final candidates, the recommendation and the ADR. Call exactly once, after verifying every candidate.",
    inputSchema: submitSchema,
    eager_input_streaming: true,
    run: async (input) => {
      const problems: string[] = [];
      for (const c of input.candidates) {
        const r = parseArchitectureYaml(c.spec_yaml);
        if (!r.arch) problems.push(`${c.name}: ${r.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`).join("; ")}`);
      }
      if (!input.candidates.some((c) => c.name === input.recommended)) problems.push(`recommended "${input.recommended}" is not one of the candidate names`);
      if (problems.length) {
        emit({ type: "tool_result", name: "submit_design", ok: false, summary: problems[0] });
        return `ERROR: fix these and call submit_design again:\n${problems.map((p) => `- ${p}`).join("\n")}`;
      }
      submission = input;
      emit({ type: "tool_result", name: "submit_design", ok: true, summary: `${input.candidates.length} candidate(s), recommended ${input.recommended}` });
      return "SUBMITTED";
    },
  });

  const useFallbacks = opts.fallbacks !== false;
  const params = {
    model,
    max_tokens: 64000,
    system: [{ type: "text" as const, text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: `Requirements:\n${requirements.trim()}` }],
    tools: [...tools, submit],
    output_config: { effort: opts.effort ?? "high" },
    max_iterations: opts.maxIterations ?? 40,
    thread: false as const,
    ...(useFallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
  };

  emit({ type: "status", message: `Designing with ${model}…` });
  let runner = client.beta.messages.toolRunner({ ...params, stream: true }, { signal: opts.signal });
  let iterations = 0;
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let finalText = "";
  for (let attempt = 0; ; attempt++) {
    try {
      for await (const stream of runner) {
        let text = "";
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            text += event.delta.text;
            emit({ type: "text", text: event.delta.text });
          }
        }
        const message = await stream.finalMessage();
        attempt = 0;
        iterations++;
        usage.inputTokens += message.usage.input_tokens ?? 0;
        usage.outputTokens += message.usage.output_tokens ?? 0;
        usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
        emit({ type: "turn", iteration: iterations, inputTokens: message.usage.input_tokens ?? 0, outputTokens: message.usage.output_tokens ?? 0 });
        if (text.trim()) finalText = text.trim();
        const hasToolUse = message.content.some((b) => b.type === "tool_use");
        if (message.stop_reason === "max_tokens" && hasToolUse) throw new TruncatedToolInput("A tool call was cut off by max_tokens");
        if (message.stop_reason === "refusal") {
          emit({ type: "error", message: "The model declined to continue this request." });
          break;
        }
      }
      break;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Could not resolve authentication method/i.test(message)) {
        throw new Error("No Claude credentials: set ANTHROPIC_API_KEY or run `ant auth login`, then retry.");
      }
      // Only an unparseable streamed tool input or a stream cut mid-way is worth re-issuing; API errors were
      // already retried by the SDK and everything else is a real failure.
      const transient = !(err instanceof Anthropic.APIError) && !(err instanceof TruncatedToolInput) && (err instanceof SyntaxError || /JSON|Unexpected end|Unterminated|terminated|socket|ECONNRESET|premature/i.test(message));
      if (!transient || attempt >= 2) throw err;
      emit({ type: "status", message: "A streamed tool call could not be parsed or the stream dropped; re-issuing the turn." });
      runner = client.beta.messages.toolRunner({ ...runner.params, stream: true }, { signal: opts.signal });
    }
  }
  if (!submission) throw new Error(`The architect stopped after ${iterations} turn(s) without submitting a design.${finalText ? ` Last message: ${finalText}` : ""}`);

  // Independent verification of what was submitted (the agent's own words are not evidence).
  emit({ type: "status", message: "Verifying submitted candidates…" });
  const candidates: DesignCandidate[] = submission.candidates.map((c) => {
    const r = parseArchitectureYaml(c.spec_yaml);
    const arch = r.arch!;
    const stress = [...arch.scenarios.keys()].find((k) => k !== "baseline") ?? "baseline";
    const mc: MonteCarloResult = ctx.verified.get(`${c.spec_yaml}|${stress}`) ?? monteCarlo(arch, { scenario: stress, runs: Math.min(8, opts.runs ?? 8) });
    const avg = analyze(arch, { load: "avg" });
    const peak = analyze(arch, { load: "peak" });
    return {
      name: c.name,
      summary: c.summary,
      rationale: c.rationale,
      specYaml: c.spec_yaml,
      spec: r.spec!,
      monthlyCost: mc.monthlyCost.p50 || avg.monthlyCost,
      costRange: [mc.monthlyCost.p10, mc.monthlyCost.p90],
      maxRho: peak.maxRho,
      sloPassRates: Object.fromEntries(mc.slos.map((s) => [s.name, s.passRate])),
      reviewScore: review(arch).score,
    };
  });
  const comparison = compareArchitectures(
    submission.candidates.map((c) => {
      const a = parseArchitectureYaml(c.spec_yaml).arch!;
      return { ...a, name: c.name };
    }),
  );
  const result: DesignResult = {
    requirements,
    candidates,
    recommended: submission.recommended,
    assumptions: submission.assumptions,
    adr: submission.adr_markdown,
    comparison,
    finalText,
    iterations,
    usage,
    model,
  };
  emit({ type: "done", result });
  return result;
}
