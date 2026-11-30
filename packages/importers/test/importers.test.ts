import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyze, resolveArchitecture, simulate } from "@preflight/core";
import { detectFormat, importDbt, importOpenLineage, importTerraformState, parseOpenLineage } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const data = (f: string) => readFileSync(join(here, "../../../examples/data", f), "utf8");

describe("importers", () => {
  it("detects formats", () => {
    expect(detectFormat(data("dbt-manifest.json"))).toBe("dbt-manifest");
    expect(detectFormat(data("dbt-run-results.json"))).toBe("dbt-run-results");
    expect(detectFormat(data("terraform.tfstate"))).toBe("terraform-state");
    expect(detectFormat(data("openlineage.jsonl"))).toBe("openlineage");
  });

  it("turns dbt artifacts into a simulatable twin with measured durations", () => {
    const r = importDbt(JSON.parse(data("dbt-manifest.json")), JSON.parse(data("dbt-run-results.json")), { warehouseSize: "M", deadline: "06:00" });
    const res = resolveArchitecture(r.spec);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    const arch = res.arch!;
    expect(arch.byId.get("fct_orders")!.params.baseDuration).toBeCloseTo(211.7, 0);
    expect(arch.byId.get("int_order_payments")!.params.materialization).toBe("ephemeral");
    expect(arch.slos.some((s) => s.type === "freshness" && s.target === "exposure_exec_kpis")).toBe(true);
    const sim = simulate(arch, { deterministic: true });
    expect(sim.batchRuns.filter((b) => b.status === "succeeded").length).toBeGreaterThan(5);
    const fct = sim.batchRuns.find((b) => b.job === "fct_orders" && b.status === "succeeded")!;
    // Duration rescaled from the observed 211.7 s on an M warehouse.
    expect(fct.end! - fct.start!).toBeGreaterThan(150);
  });

  it("maps Terraform state and wires event-source mappings, Firehose and DLQs", () => {
    const r = importTerraformState(JSON.parse(data("terraform.tfstate")));
    expect(r.spec.components.clicks.type).toBe("stream.kinesis");
    expect(r.spec.components.clicks.params!.shards).toBe(16);
    expect(r.spec.components.sessionize.params!.batchSize).toBe(500);
    expect(r.spec.flows).toEqual(expect.arrayContaining(["clicks -> sessionize", "sessionize.errors -> sessionize_dlq", "clicks -> clicks_archive", "clicks_archive -> archive"]));
    expect(r.unmapped).toContain("aws_cloudfront_distribution.cdn");
    const res = resolveArchitecture(r.spec);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(analyze(res.arch!).nodes.length).toBeGreaterThan(5);
  });

  it("reconstructs jobs, schedules and durations from OpenLineage", () => {
    const r = importOpenLineage(parseOpenLineage(data("openlineage.jsonl")));
    const res = resolveArchitecture(r.spec);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.spec.components.ingest_orders.params!.schedule).toBe("0 1 * * *");
    expect(r.spec.components.clean_orders.params!.schedule).toBeUndefined();
    expect(r.spec.flows).toEqual(expect.arrayContaining(["ingest_orders -> raw_orders"]));
  });
});
