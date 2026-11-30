import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createPreflightMcpServer } from "../src/index";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");

async function connect() {
  const server = createPreflightMcpServer({ root: repo, examplesDir: join(repo, "examples"), runs: 3 });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return client;
}

const textOf = (r: { content: unknown }) => (r.content as Array<{ type: string; text: string }>).map((c) => c.text).join("\n");

describe("MCP server", () => {
  it("lists tools, resources and prompts", async () => {
    const client = await connect();
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["simulate_architecture", "review_architecture", "optimize_architecture", "diff_architectures", "import_existing_platform"]));
    const resources = await client.listResources();
    expect(resources.resources.map((r) => r.uri)).toEqual(expect.arrayContaining(["preflight://catalog", "preflight://products", "preflight://schema", "preflight://examples/realtime-fraud.yaml"]));
    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain("design_architecture");
  });

  it("analyzes and simulates a spec by path", async () => {
    const client = await connect();
    const a = await client.callTool({ name: "analyze_architecture", arguments: { spec_path: "examples/iot-telemetry.yaml" } });
    expect(textOf(a as never)).toMatch(/Analytic estimate/);
    const s = await client.callTool({ name: "simulate_architecture", arguments: { spec_path: "examples/iot-telemetry.yaml", scenario: "reconnect_storm", runs: 2 } });
    expect(textOf(s as never)).toMatch(/Monte Carlo: 2 runs/);
  });

  it("refuses to read outside its root and reports errors as tool errors", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "review_architecture", arguments: { spec_path: "../../etc/passwd" } });
    expect(r.isError).toBe(true);
    expect(textOf(r as never)).toMatch(/Refusing to read outside/);
  });

  it("imports dbt artifacts and diffs two versions", async () => {
    const client = await connect();
    const imp = await client.callTool({ name: "import_existing_platform", arguments: { format: "dbt", path: "examples/data/dbt-manifest.json", run_results_path: "examples/data/dbt-run-results.json" } });
    expect(textOf(imp as never)).toMatch(/batch.dbt_model/);
    const d = await client.callTool({ name: "diff_architectures", arguments: { base_path: "examples/iot-telemetry.yaml", head_path: "examples/iot-telemetry.yaml" } });
    expect(textOf(d as never)).toMatch(/✅ Preflight architecture check/);
  });
});
