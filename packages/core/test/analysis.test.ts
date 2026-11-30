import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyze,
  applyPatches,
  article30Register,
  backtest,
  blastRadius,
  calibrateCostFromFocus,
  compareArchitectures,
  diffArchitectures,
  dsarPlan,
  fitUsl,
  loadArchitecture,
  optimize,
  parseArchitectureYaml,
  review,
  runway,
  sensitivity,
  usl,
  type ArchitectureSpec,
} from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const example = (name: string) => {
  const r = parseArchitectureYaml(readFileSync(join(here, "../../../examples", name), "utf8"));
  if (!r.arch || !r.spec) throw new Error(r.issues.map((i) => i.message).join("; "));
  return { arch: r.arch, spec: r.spec };
};

describe("examples", () => {
  it.each(["realtime-fraud.yaml", "batch-elt.yaml", "iot-telemetry.yaml", "cdc-lakehouse.yaml", "llm-enrichment.yaml"])("%s resolves without errors", (f) => {
    const { arch } = example(f);
    expect(arch.issues.filter((i) => i.severity === "error")).toHaveLength(0);
  });
});

describe("review", () => {
  it("finds hot components, governance issues and produces applicable fixes", () => {
    const { arch, spec } = example("realtime-fraud.yaml");
    const r = review(arch);
    const rules = r.findings.map((f) => f.rule);
    expect(rules).toContain("low-headroom");
    expect(rules).toContain("pii-external");
    const fix = r.findings.find((f) => f.rule === "low-headroom")!.fix!;
    const fixed = loadArchitecture(applyPatches(spec, fix.patches));
    expect(analyze(fixed).byId.get("fraud_scoring")!.rho).toBeLessThan(arch.settings.headroom + 0.01);
  });
  it("adds a DLQ when errors are dropped", () => {
    const a = loadArchitecture({
      name: "dlq",
      components: { s: { type: "source.events" }, k: { type: "stream.kafka" }, f: { type: "compute.flink", params: { errorRate: "1%" } } },
      flows: ["s -> k -> f"],
    });
    const f = review(a).findings.find((x) => x.rule === "missing-dlq")!;
    expect(f.severity).toBe("high");
    const fixed = loadArchitecture(applyPatches(a.spec, f.fix!.patches));
    expect(review(fixed).findings.some((x) => x.rule === "missing-dlq")).toBe(false);
  });
});

describe("optimizer", () => {
  it("repairs an over-utilised design and stays feasible", () => {
    const { spec } = example("realtime-fraud.yaml");
    const o = optimize(spec);
    expect(o.feasible).toBe(true);
    expect(o.after.maxRho).toBeLessThanOrEqual(0.8 + 1e-9);
    expect(o.changes.length).toBeGreaterThan(0);
  });
  it("cuts cost when there is slack and never drops stateful redundancy", () => {
    const { spec } = example("iot-telemetry.yaml");
    const o = optimize(spec);
    expect(o.feasible).toBe(true);
    const olap = o.changes.find((c) => c.component === "live_olap" && c.param === "nodes");
    if (olap) expect(Number(olap.to)).toBeGreaterThanOrEqual(2);
  });
});

describe("architecture CI diff", () => {
  it("flags a regression when capacity is cut", () => {
    const { arch, spec } = example("iot-telemetry.yaml");
    const head = loadArchitecture(applyPatches(spec, [{ op: "setParam", component: "telemetry", param: "shards", value: 24 }]));
    const d = diffArchitectures(arch, head, { scenarios: ["baseline"] });
    expect(d.failed).toBe(true);
    expect(d.markdown).toMatch(/Preflight architecture check/);
    expect(d.structural.params).toContainEqual({ component: "telemetry", param: "shards", from: 48, to: 24 });
  });
});

describe("impact analysis", () => {
  it("computes blast radius with upstream buffering", () => {
    const { arch } = example("realtime-fraud.yaml");
    const b = blastRadius(arch, "fraud_scoring", 3600);
    expect(b.downstream).toContain("fraud_alerts");
    expect(b.upstream.find((u) => u.id === "payments")!.consequence).toMatch(/buffers safely/);
    expect(b.affectedSlos).toContain("fraud_decision");
    expect(b.recoveryTime).toBeGreaterThan(0);
  });
  it("projects the capacity runway", () => {
    const { arch } = example("iot-telemetry.yaml");
    const r = runway(arch, { growth: 0.05, months: 24 });
    expect(r.breaksAt).toBeDefined();
    expect(r.points[0].maxRho).toBeLessThan(r.points[r.breaksAt!].maxRho);
  });
  it("ranks sensitivity of cost to uncertain inputs", () => {
    const { arch } = example("batch-elt.yaml");
    const s = sensitivity(arch, { metric: "cost" });
    expect(s.items.length).toBeGreaterThan(0);
    expect(s.items[0].swing).toBeGreaterThanOrEqual(s.items[s.items.length - 1].swing);
  });
  it("compares alternatives and recommends a viable one", () => {
    const { spec } = example("iot-telemetry.yaml");
    const a = loadArchitecture({ ...spec, name: "48-shards" } as ArchitectureSpec);
    const b = loadArchitecture(applyPatches({ ...spec, name: "96-shards" } as ArchitectureSpec, [{ op: "setParam", component: "telemetry", param: "shards", value: 96 }]));
    const c = compareArchitectures([a, b]);
    expect(c.entries).toHaveLength(2);
    expect(c.recommended).toBeDefined();
  });
});

describe("governance", () => {
  it("plans GDPR erasure across stores", () => {
    const { arch } = example("realtime-fraud.yaml");
    const plans = dsarPlan(arch);
    const p = plans.find((x) => x.origin === "mobile_app")!;
    expect(p.steps.map((s) => s.component)).toContain("payments");
    expect(article30Register(arch)).toMatch(/Record of processing/);
  });
});

describe("calibration", () => {
  it("recovers USL parameters from load-test points", () => {
    const truth = { l: 1200, s: 0.04, k: 0.0005 };
    const pts = [1, 2, 4, 8, 16, 32, 64].map((n) => ({ n, throughput: truth.l * usl(n, truth.s, truth.k) }));
    const fit = fitUsl(pts);
    expect(fit.lambda1).toBeCloseTo(1200, -1);
    expect(fit.sigma).toBeCloseTo(0.04, 2);
    expect(fit.r2).toBeGreaterThan(0.999);
  });
  it("calibrates cost factors from a FOCUS export", () => {
    const { arch } = example("iot-telemetry.yaml");
    const modelled = analyze(arch, { load: "avg" }).costByComponent.telemetry;
    const csv = [
      "BilledCost,ServiceName,ResourceId,ChargePeriodStart,ChargePeriodEnd",
      `${(modelled * 1.3).toFixed(2)},Amazon Kinesis Data Streams,arn:aws:kinesis:telemetry,2026-10-01T00:00:00Z,2026-10-31T10:00:00Z`,
    ].join("\n");
    const cal = calibrateCostFromFocus(arch, csv);
    const t = cal.components.find((c) => c.component === "telemetry")!;
    expect(t.factor).toBeGreaterThan(1.2);
    expect(t.factor).toBeLessThan(1.4);
  });
  it("backtests the twin against observed metrics", () => {
    const a = loadArchitecture({
      name: "bt",
      settings: { tick: "10s" },
      components: {
        src: { type: "source.events", params: { profile: "constant", burstiness: 0 } },
        k: { type: "stream.kafka" },
        svc: { type: "compute.k8s_service", params: { replicas: 4, autoscale: false } },
      },
      flows: ["src -> k -> svc"],
    });
    const rows = ["timestamp,component,metric,value"];
    for (let t = 0; t <= 3600; t += 300) {
      rows.push(`${t},src,rate,1000`);
      rows.push(`${t},svc,throughput,1000`);
    }
    const bt = backtest(a, rows.join("\n"));
    expect(bt.metrics[0].mape).toBeLessThan(0.05);
    expect(bt.accuracy).toBeGreaterThan(0.95);
  });
});
