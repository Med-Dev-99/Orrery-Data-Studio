import { z } from "zod";
import {
  analyze,
  analyzeHosting,
  formatHosting,
  getHostPlan,
  HOST_PLANS,
  blastRadius,
  catalogSummary,
  formatAnalytic,
  formatBlast,
  formatMonteCarlo,
  formatOptimize,
  formatReview,
  formatRunway,
  formatSimClock,
  getComponentType,
  getPreset,
  listPresets,
  monteCarlo,
  optimize,
  parseArchitectureYaml,
  parseDuration,
  review,
  runway,
  stringifyArchitecture,
  type ArchitectureSpec,
  type MonteCarloResult,
  type ResolvedArchitecture,
} from "@preflight/core";
import { generate, TARGETS, type Target } from "@preflight/codegen";

/** Shared tool layer: the in-app architect agent and the MCP server expose exactly these operations. */

export const toolSchemas = {
  list_component_types: z.object({ family: z.string().optional().describe("Optional family filter: source, ingest, stream, compute, batch, storage, warehouse, orchestrator, serving, governance") }),
  describe_component_type: z.object({ type: z.string().describe('Component type id, e.g. "stream.kafka"') }),
  validate_architecture: z.object({ spec_yaml: z.string().describe("Complete Preflight architecture spec in YAML") }),
  analyze_architecture: z.object({
    spec_yaml: z.string(),
    scenario: z.string().optional().describe("Scenario name (default baseline)"),
    load: z.enum(["peak", "avg"]).optional().describe("peak (default) sizes for the busiest moment; avg gives the typical monthly cost"),
  }),
  simulate_architecture: z.object({
    spec_yaml: z.string(),
    scenario: z.string().optional(),
    runs: z.number().int().min(1).max(200).optional().describe("Monte Carlo runs (default 12)"),
  }),
  review_architecture: z.object({ spec_yaml: z.string() }),
  optimize_architecture: z.object({
    spec_yaml: z.string(),
    scenario: z.string().optional(),
    headroom: z.number().min(0.3).max(0.95).optional().describe("Target max peak utilisation (default from the spec, usually 0.8)"),
  }),
  blast_radius: z.object({ spec_yaml: z.string(), component: z.string(), outage: z.string().optional().describe('Outage duration, e.g. "1h"') }),
  capacity_runway: z.object({ spec_yaml: z.string(), growth: z.number().optional().describe("Monthly growth as a ratio, e.g. 0.06"), months: z.number().int().optional() }),
  generate_artifacts: z.object({ spec_yaml: z.string(), targets: z.array(z.enum(TARGETS)).optional().describe("Default: terraform, kafka, alerts (selfhost for designs on your own servers)") }),
  analyze_hosting: z.object({ spec_yaml: z.string(), scenario: z.string().optional() }),
  list_server_plans: z.object({ provider: z.string().optional().describe('Optional provider filter, e.g. "Hetzner", "DigitalOcean", "OVHcloud"') }),
};

export type ToolName = keyof typeof toolSchemas;

export const toolDescriptions: Record<ToolName, string> = {
  list_component_types:
    "List the component types Preflight can simulate (type id, what it models, key parameters with defaults, ports). Call once before writing specs; never invent types or parameters.",
  describe_component_type: "Full parameter list of one component type, including advanced parameters, failure modes and price sources.",
  validate_architecture: "Parse and validate a spec. Returns errors with paths, or a short summary when valid. Validate after every edit.",
  analyze_architecture:
    "Instant steady-state analysis (queueing theory + flow balance): per-component utilisation, latency, capacity limits, analytic SLO checks and monthly cost. Fast; use it while iterating.",
  simulate_architecture:
    "Monte Carlo simulation (bursty traffic, autoscaling lag, backpressure, incidents, retries, batch contention, warehouse billing). Returns cost ranges, SLO pass probabilities and the incident timeline. Use for verification.",
  review_architecture: "Design review: findings by severity (capacity, reliability, governance/GDPR, cost) with evidence and automatic fixes.",
  optimize_architecture: "Searches tunable parameters for the cheapest configuration that keeps peak utilisation under the headroom target and analytic SLOs passing. Returns changes and the optimized spec YAML.",
  blast_radius: "What breaks, what buffers and how long recovery takes if a component goes down.",
  capacity_runway: "Month-by-month growth projection: when headroom, SLOs or budget run out.",
  generate_artifacts: "Generate deployable artifacts (Terraform, Kafka topics, dbt, Airflow, alerts, runbooks, selfhost bundle...) sized from the simulation. Returns the file list with excerpts.",
  analyze_hosting:
    "Self-hosting report for designs on your own servers (hosting.server components with residents placed by `host:`): per-server CPU/memory/disk fit at peak, disk runway, traffic vs quota and overage, cheapest fitting plan, backups with RPO/RTO, internet exposure, ops hours and TCO.",
  list_server_plans: "Server plans (VPS, dedicated, bare metal) with vCPU, memory, disk, included traffic and monthly price, for choosing hosting.server plans.",
};

export interface ToolContext {
  defaultRuns: number;
  /** Monte Carlo results by spec text, so submitted designs reuse their verification. */
  verified: Map<string, MonteCarloResult>;
}

export function createToolContext(defaultRuns = 12): ToolContext {
  return { defaultRuns, verified: new Map() };
}

function load(specYaml: string): { arch: ResolvedArchitecture; spec: ArchitectureSpec; warnings: string } {
  const r = parseArchitectureYaml(specYaml);
  if (!r.arch || !r.spec) {
    const errs = r.issues.filter((i) => i.severity === "error").map((i) => `- ${i.path}: ${i.message}`);
    throw new ToolError(`The spec is invalid. Fix these errors and retry:\n${errs.join("\n")}`);
  }
  const warnings = r.issues.filter((i) => i.severity === "warning").map((i) => `- ${i.path}: ${i.message}`).join("\n");
  return { arch: r.arch, spec: r.spec, warnings };
}

export class ToolError extends Error {}

function catalogText(family?: string): string {
  const all = catalogSummary().filter((t) => !family || t.family === family);
  const presets = listPresets();
  return all
    .map((t) => {
      const params = t.params.map((p) => `${p.key}${p.default !== undefined && p.default !== "" ? `=${JSON.stringify(p.default)}` : ""}${p.options ? ` (${p.options.join("|")})` : ""}`).join(", ");
      const products = presets.filter((p) => p.type === t.type).map((p) => p.id);
      return `- **${t.type}** (${t.kind}) — ${t.title}: ${t.description} Ports: ${t.ports.join(", ")}. Params: ${params}${products.length ? `\n  Products (use as \`type\` to get vendor defaults and prices): ${products.join(", ")}` : ""}`;
    })
    .join("\n");
}

const SPEC_REFERENCE = `Spec format reference (YAML):
name: my-pipeline
settings: { currency: EUR, region: eu-west-1, headroom: 80% }
components:
  app:    { type: source.events, params: { rate: 20k/s, recordSize: 1KB, peakToAvg: 1.8 }, data: { classification: pii, residency: eu } }
  events: { type: stream.kafka, params: { partitions: 48, retention: 3d } }
  scorer: { type: compute.flink, params: { parallelism: 24 } }
  dlq:    { type: queue.sqs }
flows:
  - app -> events -> scorer          # chains and fan-outs ("a -> b, c") are allowed
  - scorer.errors -> dlq             # ports: out (default), errors, late
  - { from: scorer, to: alerts, fraction: 2% }
slos:
  fast:  { type: latency, from: app, to: alerts, percentile: p99, threshold: 2s }
  ready: { type: deadline, target: nightly_job, by: "06:00" }
  fresh: { type: freshness, target: dashboard, max: 2h }
  loss:  { type: data_loss, max: 0 }
  budget: { type: cost, budget: 10000 }
scenarios:
  peak_day: { traffic: { spikes: [{ at: "19:00", duration: 2h, factor: 3 }] } }
  outage:   { incidents: [{ type: outage, target: scorer, at: "20:00", duration: 15m }] }
Self-hosting: servers are components too, and other components run on them with "host:"
  vps1:   { type: hetzner.cloud_cx, params: { plan: hetzner.cx33 } }        # list_server_plans for plans and prices
  db:     { type: postgres.self_hosted, host: vps1 }                         # only self-hosted products can be placed
  proxy:  { type: caddy, host: vps1 }                                        # reverse proxy with automatic HTTPS
  db_bk:  { type: restic, host: vps1, params: { of: db, destination: b2 } }  # offsite backup (b2: backblaze.b2)
  Residents share the server's vCPU/RAM/disk/traffic (contention, OOM, disk full, outages). settings.labourRate prices ops hours (TCO). Use analyze_hosting, then generate_artifacts with targets [selfhost].
Types: a behaviour model (stream.kafka) or a named product (aws.msk, confluent.standard, gcp.pubsub, aws.dynamodb, pinecone, aws.athena, anthropic.claude_haiku_5_5...): products carry the vendor's defaults and prices; prefer them when the user names a vendor or cloud.
Units: rates "5k/s" "3M/h", sizes "1.2KB" "50GB", durations "250ms" "5m" "1d", ratios 0.2 or "20%". Batch jobs use params.schedule (cron) or run after upstream batch jobs. Warehouses/orchestrators are referenced by params (warehouse: wh, orchestrator: airflow), never by flows.`;

export const SPEC_FORMAT = SPEC_REFERENCE;

/** Executes a tool by name. Errors that the model can fix are returned as text, prefixed with ERROR. */
export async function runTool(ctx: ToolContext, name: ToolName, input: unknown): Promise<string> {
  try {
    return await dispatch(ctx, name, toolSchemas[name].parse(input) as never);
  } catch (e) {
    if (e instanceof ToolError) return `ERROR: ${e.message}`;
    if (e instanceof z.ZodError) return `ERROR: invalid tool input: ${e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
    return `ERROR: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function dispatch(ctx: ToolContext, name: ToolName, input: Record<string, never>): Promise<string> {
  const i = input as Record<string, unknown>;
  switch (name) {
    case "list_component_types":
      return `${catalogText(i.family as string | undefined)}\n\n${SPEC_REFERENCE}`;
    case "describe_component_type": {
      const preset = getPreset(String(i.type));
      const t = getComponentType(preset ? preset.type : String(i.type));
      if (!t) throw new ToolError(`Unknown component type or product "${String(i.type)}". Call list_component_types.`);
      const productLines = preset
        ? [
            `## ${preset.id} — ${preset.title} (${preset.vendor})`,
            `${preset.description} Modelled as ${t.type}.`,
            preset.params ? `Preset defaults: ${Object.entries(preset.params).map(([k, v]) => `${k}=${typeof v === "object" ? `price(${v.price}${v.times ? ` × ${v.times}` : ""})` : JSON.stringify(v)}`).join(", ")}` : "",
            preset.prices ? `Vendor prices: ${Object.entries(preset.prices).map(([a, b]) => `${a} → ${b}`).join(", ")}` : "",
            preset.pricing ? `Pricing note: ${preset.pricing}` : "",
            "",
          ].filter((l, k, arr) => l !== "" || k === arr.length - 1)
        : [];
      return [
        ...productLines,
        `## ${t.type} — ${t.title}`,
        t.description,
        `Kind: ${t.kind}. Ports: out${t.ports.length ? ", " + t.ports.join(", ") : ""}. Examples: ${t.examples.join(", ")}.`,
        "",
        "Parameters:",
        ...t.params.map((p) => `- ${p.key} (${p.kind}${p.options ? `: ${p.options.join("|")}` : ""}) default ${JSON.stringify(p.default)}${p.tunable ? " [tunable]" : ""}${p.uncertainty ? ` [uncertain ±${Math.round(p.uncertainty * 100)}%]` : ""}: ${p.description}`),
        "",
        "Failure modes:",
        ...t.failureModes.map((f) => `- ${f.title}: ${f.symptom} → ${f.mitigation}`),
      ].join("\n");
    }
    case "validate_architecture": {
      const { arch, warnings } = load(String(i.spec_yaml));
      return `VALID: "${arch.name}" with ${arch.components.length} components, ${arch.flows.length} flows, ${arch.slos.length} SLOs, scenarios: ${[...arch.scenarios.keys()].join(", ")}.${warnings ? `\nWarnings:\n${warnings}` : ""}`;
    }
    case "analyze_architecture": {
      const { arch } = load(String(i.spec_yaml));
      const a = analyze(arch, { scenario: i.scenario as string | undefined, load: (i.load as "peak" | "avg" | undefined) ?? "peak" });
      const avg = i.load === "avg" ? a : analyze(arch, { scenario: i.scenario as string | undefined, load: "avg" });
      return `${formatAnalytic(a)}\n\nTypical monthly cost (average load): ${Math.round(avg.monthlyCost)} ${arch.settings.currency}.`;
    }
    case "simulate_architecture": {
      const spec = String(i.spec_yaml);
      const { arch } = load(spec);
      const scenario = (i.scenario as string | undefined) ?? "baseline";
      if (!arch.scenarios.has(scenario)) throw new ToolError(`Unknown scenario "${scenario}". Available: ${[...arch.scenarios.keys()].join(", ")}`);
      const mc = monteCarlo(arch, { scenario, runs: (i.runs as number | undefined) ?? ctx.defaultRuns });
      ctx.verified.set(`${spec}|${scenario}`, mc);
      const ev = mc.representative.events.filter((e) => e.severity !== "info").slice(0, 10);
      return [formatMonteCarlo(mc), ev.length ? `\nRepresentative run timeline:\n${ev.map((e) => `- ${formatSimClock(e.t)} ${e.message}`).join("\n")}` : ""].join("\n");
    }
    case "review_architecture": {
      const { arch } = load(String(i.spec_yaml));
      return formatReview(review(arch));
    }
    case "optimize_architecture": {
      const { spec, arch } = load(String(i.spec_yaml));
      const o = optimize(spec, { scenario: i.scenario as string | undefined, headroom: i.headroom as number | undefined });
      return `${formatOptimize(o, arch.settings.currency)}\n\nOptimized spec:\n\`\`\`yaml\n${stringifyArchitecture(o.spec)}\`\`\``;
    }
    case "blast_radius": {
      const { arch } = load(String(i.spec_yaml));
      const outage = i.outage ? parseDuration(String(i.outage)) : 3600;
      return formatBlast(blastRadius(arch, String(i.component), outage), arch.settings.currency);
    }
    case "capacity_runway": {
      const { arch } = load(String(i.spec_yaml));
      return formatRunway(runway(arch, { growth: i.growth as number | undefined, months: i.months as number | undefined }), arch.settings.currency);
    }
    case "analyze_hosting": {
      const { arch } = load(String(i.spec_yaml));
      return formatHosting(analyzeHosting(arch, { scenario: i.scenario as string | undefined }), arch.settings.currency, arch.settings.fx);
    }
    case "list_server_plans": {
      const want = (i.provider as string | undefined)?.toLowerCase();
      const plans = HOST_PLANS.filter((p) => !want || p.provider.toLowerCase().includes(want) || p.line.includes(want));
      const productOf = (line: string) => listPresets().find((x) => typeof x.params?.plan === "string" && getHostPlan(x.params.plan)?.line === line)?.id ?? line;
      const lines = plans.map((p) => `- ${p.id} (product ${productOf(p.line)}): ${p.provider} ${p.title}, ${p.vcpu} ${p.dedicated ? "dedicated" : "shared"} vCPU, ${p.memGb} GB, ${p.diskGb} GB, ${Number.isFinite(p.trafficTb) ? `${p.trafficTb} TB` : "unmetered"} traffic, $${p.usdMonth}/month [${p.confidence} confidence]`);
      return lines.length ? ["Server plans (set params.plan on a hosting.server product of the same line):", ...lines].join("\n") : `No plans for "${String(i.provider)}".`;
    }
    case "generate_artifacts": {
      const { arch } = load(String(i.spec_yaml));
      const targets = ((i.targets as Target[] | undefined) ?? ["terraform", "kafka", "alerts"]) as Target[];
      const b = generate(arch, targets);
      const excerpt = Object.entries(b.files)
        .slice(0, 6)
        .map(([p, c]) => `### ${p}\n\`\`\`\n${c.split("\n").slice(0, 25).join("\n")}\n\`\`\``)
        .join("\n");
      return `Generated ${Object.keys(b.files).length} files:\n${Object.keys(b.files).map((p) => `- ${p}`).join("\n")}\n\n${excerpt}`;
    }
  }
}

export function summarizeToolResult(text: string): string {
  const firstLine = text.split("\n").find((l) => l.trim()) ?? "";
  return firstLine.replace(/^#+\s*/, "").slice(0, 160);
}
