import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, REPO_ROOT } from "../src/main";

const ex = (f: string) => join(REPO_ROOT, "examples", f);
let out = "";
let err = "";

beforeEach(() => {
  out = "";
  err = "";
  vi.spyOn(process.stdout, "write").mockImplementation((s: string | Uint8Array) => {
    out += String(s);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => {
    err += String(s);
    return true;
  });
  process.env.NO_COLOR = "1";
});
afterEach(() => vi.restoreAllMocks());

describe("preflight CLI", () => {
  it("prints help and validates specs with exit codes", async () => {
    expect(await main(["--help"])).toBe(0);
    expect(out).toMatch(/simulate/);
    expect(await main(["validate", ex("iot-telemetry.yaml")])).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), "pf-"));
    const bad = join(dir, "bad.yaml");
    writeFileSync(bad, "name: x\ncomponents:\n  a: { type: nope.nope }\n");
    expect(await main(["validate", bad])).toBe(1);
    expect(err).toMatch(/Unknown component type/);
  });

  it("emits machine-readable analysis", async () => {
    expect(await main(["analyze", ex("realtime-fraud.yaml"), "--json"])).toBe(0);
    const j = JSON.parse(out);
    expect(j.monthlyCost).toBeGreaterThan(1000);
    expect(j.nodes.length).toBe(12);
  });

  it("gates CI on behavioural regressions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-"));
    const head = join(dir, "head.yaml");
    writeFileSync(head, readFileSync(ex("iot-telemetry.yaml"), "utf8").replace("shards: 48", "shards: 24"));
    const report = join(dir, "report.md");
    expect(await main(["diff", ex("iot-telemetry.yaml"), head, "--scenario", "baseline", "--out", report, "--md"])).toBe(1);
    expect(readFileSync(report, "utf8")).toMatch(/❌ Preflight architecture check/);
    out = "";
    expect(await main(["diff", ex("iot-telemetry.yaml"), ex("iot-telemetry.yaml"), "--md"])).toBe(0);
  });

  it("generates artifacts and imports dbt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-"));
    expect(await main(["generate", ex("batch-elt.yaml"), "--target", "dbt", "--target", "terraform", "--out", dir])).toBe(0);
    expect(existsSync(join(dir, "terraform/main.tf"))).toBe(true);
    expect(existsSync(join(dir, "dbt/models/staging/stg_crm.sql"))).toBe(true);
    const spec = join(dir, "jaffle.yaml");
    expect(await main(["import", "auto", join(REPO_ROOT, "examples/data/dbt-manifest.json"), "--run-results", join(REPO_ROOT, "examples/data/dbt-run-results.json"), "--out", spec])).toBe(0);
    expect(await main(["validate", spec])).toBe(0);
  });

  it("calibrates from load tests and bills", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-"));
    const spec = join(dir, "fraud.yaml");
    writeFileSync(spec, readFileSync(ex("realtime-fraud.yaml"), "utf8"));
    expect(await main(["calibrate", "usl", spec, "fraud_scoring", "--data", join(REPO_ROOT, "examples/data/loadtest-flink.csv"), "--write"])).toBe(0);
    expect(out).toMatch(/USL fit/);
    expect(readFileSync(spec, "utf8")).toMatch(/calibrated: true/);
    out = "";
    expect(await main(["calibrate", "cost", ex("iot-telemetry.yaml"), "--focus", join(REPO_ROOT, "examples/data/focus-billing.csv")])).toBe(0);
    expect(out).toMatch(/raw_archive/);
  });
});
