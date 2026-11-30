import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { designArchitecture, runTool, createToolContext, type ArchitectEvent } from "../src/index";

const SPEC = `name: clickstream
settings: { region: eu-west-1 }
components:
  app: { type: source.events, params: { rate: 2k/s }, data: { classification: internal } }
  events: { type: stream.kafka, params: { partitions: 12 } }
  sessions: { type: compute.flink, params: { parallelism: 4 } }
  dlq: { type: queue.sqs }
  lake: { type: storage.s3 }
flows:
  - app -> events -> sessions -> lake
  - sessions.errors -> dlq
slos:
  fresh: { type: latency, from: app, to: sessions, percentile: p99, threshold: 5s }
scenarios:
  spike: { traffic: { spikes: [{ at: "12:00", duration: 1h, factor: 2 }] } }
`;

type Turn = { tool: string; input: Record<string, unknown> } | { text: string };

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((e) => `event: ${e.type as string}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

function turnEvents(turn: Turn, n: number): string {
  const start = { type: "message_start", message: { id: `msg_${n}`, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 800 } } };
  if ("text" in turn) {
    return sse([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: turn.text } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } },
      { type: "message_stop" },
    ]);
  }
  const json = JSON.stringify(turn.input);
  return sse([
    start,
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${n}`, name: turn.tool, input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(0, Math.floor(json.length / 2)) } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(Math.floor(json.length / 2)) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 300 } },
    { type: "message_stop" },
  ]);
}

function scriptedClient(turns: Turn[]) {
  const requests: Array<Record<string, unknown>> = [];
  let n = 0;
  const fakeFetch = async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body ?? "{}")));
    const turn = turns[Math.min(n, turns.length - 1)];
    n++;
    return new Response(turnEvents(turn, n), { status: 200, headers: { "content-type": "text/event-stream", "request-id": `req_${n}` } });
  };
  const client = new Anthropic({ apiKey: "test-key", fetch: fakeFetch as unknown as typeof fetch, maxRetries: 0 });
  return { client, requests };
}

describe("architect agent", () => {
  it("runs the tool loop, verifies the submitted design and reports events", async () => {
    const { client, requests } = scriptedClient([
      { tool: "list_component_types", input: {} },
      { tool: "validate_architecture", input: { spec_yaml: SPEC } },
      { tool: "simulate_architecture", input: { spec_yaml: SPEC, scenario: "spike", runs: 3 } },
      {
        tool: "submit_design",
        input: {
          candidates: [{ name: "flink-on-kafka", summary: "Kafka + Flink sessionization", rationale: "p99 within target in simulation", spec_yaml: SPEC }],
          recommended: "flink-on-kafka",
          assumptions: ["2k events/s average"],
          adr_markdown: "# ADR\nUse Kafka + Flink.",
        },
      },
      { text: "Recommended flink-on-kafka: it meets the 5s p99 in simulation." },
    ]);
    const events: ArchitectEvent[] = [];
    const result = await designArchitecture("Sessionize 2k clicks/s with 5s p99 latency, EU only.", { client, runs: 3, onEvent: (e) => events.push(e) });

    expect(requests).toHaveLength(5);
    const first = requests[0];
    expect(first.model).toBe("claude-opus-5-5");
    expect(first.stream).toBe(true);
    expect(first.fallbacks).toBe("default");
    expect((first.output_config as { effort: string }).effort).toBe("high");
    const tools = first.tools as Array<{ name: string; eager_input_streaming?: boolean; input_schema: unknown }>;
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["simulate_architecture", "optimize_architecture", "submit_design"]));
    expect(tools.every((t) => t.eager_input_streaming === true)).toBe(true);
    // Tool results are sent back to the model.
    const lastMessages = requests[3].messages as Array<{ role: string; content: unknown }>;
    expect(JSON.stringify(lastMessages)).toMatch(/Monte Carlo/);

    expect(result.recommended).toBe("flink-on-kafka");
    expect(result.candidates[0].monthlyCost).toBeGreaterThan(0);
    expect(result.candidates[0].sloPassRates.fresh).toBeGreaterThanOrEqual(0);
    expect(result.iterations).toBe(5);
    expect(result.finalText).toMatch(/Recommended/);
    expect(events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name)).toEqual(["list_component_types", "validate_architecture", "simulate_architecture"]);
    expect(events.some((e) => e.type === "done")).toBe(true);
  });

  it("returns fixable errors to the model instead of throwing", async () => {
    const ctx = createToolContext(2);
    const out = await runTool(ctx, "validate_architecture", { spec_yaml: "name: x\ncomponents:\n  a: { type: stream.kafak }\n" });
    expect(out).toMatch(/^ERROR: The spec is invalid/);
    expect(out).toMatch(/did you mean "stream.kafka"/);
  });

  it("rejects a submission whose recommendation is not a candidate", async () => {
    const { client } = scriptedClient([
      { tool: "submit_design", input: { candidates: [{ name: "a", summary: "s", rationale: "r", spec_yaml: SPEC }], recommended: "b", assumptions: [], adr_markdown: "x" } },
      { text: "I could not submit." },
    ]);
    await expect(designArchitecture("anything", { client, runs: 2 })).rejects.toThrow(/without submitting/);
  });
});
