import { describe, expect, it } from "vitest";
import { analyze, Histogram, loadArchitecture, monteCarlo, resolveArchitecture, simulate, type ArchitectureSpec } from "../src/index";

function arch(spec: Omit<ArchitectureSpec, "name"> & { name?: string }) {
  return loadArchitecture({ name: "test", ...spec });
}

describe("spec validation", () => {
  it("reports unknown types with suggestions", () => {
    const r = resolveArchitecture({ name: "x", components: { k: { type: "stream.kafak" } } });
    expect(r.arch).toBeUndefined();
    expect(r.issues[0].message).toMatch(/did you mean "stream.kafka"/);
  });
  it("rejects bad ports, refs and pool flows", () => {
    const r = resolveArchitecture({
      name: "x",
      components: {
        s: { type: "source.events" },
        k: { type: "stream.kafka" },
        wh: { type: "warehouse.snowflake" },
        m: { type: "batch.dbt_model", params: { warehouse: "k" } },
      },
      flows: ["s.errors -> k", "s -> wh"],
    });
    const msgs = r.issues.filter((i) => i.severity === "error").map((i) => i.message).join("\n");
    expect(msgs).toMatch(/no "errors" port/);
    expect(msgs).toMatch(/not part of the data path/);
    expect(msgs).toMatch(/expected warehouse/);
  });
  it("parses uncertain params into distributions", () => {
    const a = arch({
      components: { s: { type: "source.events", params: { rate: { value: "10k/s", uncertainty: "30%" } } }, k: { type: "stream.kafka" } },
      flows: ["s -> k"],
    });
    expect(a.byId.get("s")!.distributions.rate).toEqual({ kind: "lognormal", median: 10000, cv: 0.3 });
    // catalog defaults with uncertainty become priors too
    expect(a.byId.get("k")!.distributions.brokerThroughput).toBeDefined();
  });
});

describe("simulation physics", () => {
  it("reproduces M/M/1 latency (mean 1/(mu-lambda))", () => {
    const a = arch({
      settings: { horizon: "2h", tick: "10s" },
      components: {
        src: { type: "source.events", params: { rate: "80/s", profile: "constant", burstiness: 0 } },
        svc: { type: "compute.k8s_service", params: { replicas: 1, concurrencyPerReplica: 1, serviceTime: "10ms", autoscale: false } },
        out: { type: "serving.app" },
      },
      flows: ["src -> svc -> out"],
      slos: { lat: { type: "latency", from: "src", to: "svc", percentile: "p99", threshold: "1s" } },
    });
    const r = simulate(a, { deterministic: true });
    const h = Histogram.fromJSON(r.latency.lat);
    // service cv is 0.8 (not exponential), so mean = 40ms wait + 10ms service
    expect(h.mean()).toBeGreaterThan(0.047);
    expect(h.mean()).toBeLessThan(0.053);
    expect(h.quantile(0.99)).toBeGreaterThan(0.19);
    expect(h.quantile(0.99)).toBeLessThan(0.27);
  });

  it("conserves records along a linear pipeline", () => {
    const a = arch({
      settings: { horizon: "6h" },
      components: {
        src: { type: "source.events", params: { rate: "2k/s", profile: "diurnal" } },
        k: { type: "stream.kafka", params: { partitions: 12 } },
        f: { type: "compute.flink", params: { parallelism: 4, throughputPerSlot: "1k/s" } },
        sink: { type: "serving.app" },
      },
      flows: ["src -> k -> f -> sink"],
    });
    const r = simulate(a);
    const buffered = r.produced - r.delivered - r.lost.total;
    expect(buffered).toBeGreaterThanOrEqual(-1);
    // Only what is still in flight (lag) may be missing.
    const lag = r.nodes.find((n) => n.id === "f")!;
    expect(buffered).toBeLessThanOrEqual(lag.maxBacklog + 1);
  });

  it("grows backlog linearly under overload: (lambda - mu) * t", () => {
    const a = arch({
      settings: { horizon: "1h", tick: "10s" },
      components: {
        src: { type: "source.events", params: { rate: "1000/s", profile: "constant", burstiness: 0 } },
        k: { type: "stream.kafka", params: { partitions: 64, retention: "7d" } },
        f: { type: "compute.flink", params: { parallelism: 1, throughputPerSlot: "600/s", uslSigma: 0, uslKappa: 0, keySkew: 0 } },
      },
      flows: ["src -> k -> f"],
    });
    const r = simulate(a, { deterministic: true });
    const f = r.nodes.find((n) => n.id === "f")!;
    // 400 rec/s of excess for 3600 s
    expect(f.maxBacklog).toBeGreaterThan(400 * 3600 * 0.97);
    expect(f.maxBacklog).toBeLessThan(400 * 3600 * 1.03);
    expect(r.lost.total).toBe(0);
  });

  it("loses data when a consumer outage outlasts retention", () => {
    const base: Omit<ArchitectureSpec, "name"> = {
      settings: { horizon: "6h", tick: "30s" },
      components: {
        src: { type: "source.events", params: { rate: "100/s", profile: "constant", burstiness: 0 } },
        k: { type: "stream.kafka", params: { retention: "1h" } },
        c: { type: "compute.k8s_service", params: { replicas: 2, autoscale: false } },
      },
      flows: ["src -> k -> c"],
      scenarios: {
        short: { incidents: [{ type: "outage", target: "c", at: "1h", duration: "30m" }] },
        long: { incidents: [{ type: "outage", target: "c", at: "1h", duration: "2h" }] },
      },
    };
    const a = arch(base);
    expect(simulate(a, { scenario: "short", deterministic: true }).lost.total).toBe(0);
    const long = simulate(a, { scenario: "long", deterministic: true });
    expect(long.lost.retention).toBeGreaterThan(100 * 3600 * 0.9);
  });

  it("throttles producers at Kinesis shard limits", () => {
    const a = arch({
      settings: { horizon: "30m", tick: "5s" },
      components: {
        src: { type: "source.events", params: { rate: "5k/s", profile: "constant", burstiness: 0, recordSize: "200B", clientBuffer: "10s" } },
        ks: { type: "stream.kinesis", params: { shards: 2 } },
        c: { type: "compute.lambda" },
      },
      flows: ["src -> ks -> c"],
    });
    const an = analyze(a, { load: "avg" });
    expect(an.byId.get("ks")!.mu).toBeCloseTo(2000, 0);
    const r = simulate(a, { deterministic: true });
    // 3k/s cannot be ingested; the 10 s producer buffer overflows
    expect(r.lost.producerBuffer).toBeGreaterThan(3000 * 1700);
  });

  it("runs batch DAGs on a shared warehouse and checks deadlines", () => {
    const mk = (size: string) =>
      arch({
        components: {
          raw: { type: "source.files", params: { volume: "2TB", every: "1d", at: "01:00" } },
          wh: { type: "warehouse.snowflake", params: { size, autoSuspend: "60s" } },
          stg: { type: "batch.dbt_model", params: { warehouse: "wh", materialization: "incremental", schedule: "0 2 * * *" } },
          mart: { type: "batch.dbt_model", params: { warehouse: "wh", materialization: "table", tableSize: "200GB" } },
          bi: { type: "serving.bi_dashboard", params: { users: 0 } },
        },
        flows: ["raw -> stg -> mart -> bi"],
        slos: { ready: { type: "deadline", target: "mart", by: "06:00" } },
      });
    const big = simulate(mk("XL"), { deterministic: true });
    expect(big.slos[0].pass).toBe(true);
    expect(big.batchRuns.filter((r) => r.status === "succeeded").length).toBeGreaterThanOrEqual(2);
    const small = simulate(mk("XS"), { deterministic: true });
    expect(small.slos[0].pass).toBe(false);
    // Bigger warehouse costs more per hour but runs shorter; both bill only while awake.
    const whBig = big.nodes.find((n) => n.id === "wh")!;
    expect(whBig.awakeSeconds!).toBeLessThan(big.horizon * 0.3);
  });

  it("agrees with the analytic tier on steady-state cost", () => {
    const a = arch({
      components: {
        src: { type: "source.events", params: { rate: "10k/s", profile: "diurnal" } },
        k: { type: "stream.kafka", params: { partitions: 24 } },
        f: { type: "compute.flink", params: { parallelism: 16 } },
        lake: { type: "storage.s3" },
      },
      flows: ["src -> k -> f -> lake"],
    });
    const an = analyze(a, { load: "avg" });
    const r = simulate(a, { deterministic: true });
    expect(Math.abs(r.monthlyCost - an.monthlyCost) / an.monthlyCost).toBeLessThan(0.1);
  });

  it("monte carlo is reproducible and reports ranges", () => {
    const a = arch({
      settings: { horizon: "6h" },
      components: {
        src: { type: "source.events", params: { rate: "5k/s" } },
        k: { type: "stream.kafka" },
        f: { type: "compute.flink", params: { parallelism: 4 } },
      },
      flows: ["src -> k -> f"],
      slos: { lat: { type: "latency", from: "src", to: "f", threshold: "5s" } },
    });
    const m1 = monteCarlo(a, { runs: 6, seed: 7 });
    const m2 = monteCarlo(a, { runs: 6, seed: 7 });
    expect(m1.monthlyCost.p50).toBeCloseTo(m2.monthlyCost.p50, 6);
    expect(m1.slos[0].passRate).toBe(m2.slos[0].passRate);
    expect(m1.monthlyCost.p90).toBeGreaterThanOrEqual(m1.monthlyCost.p10);
    expect(m1.uncertainParameters.length).toBeGreaterThan(0);
  });
});
