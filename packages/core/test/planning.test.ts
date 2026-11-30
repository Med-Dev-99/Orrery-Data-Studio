import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyze,
  applyPatches,
  cloudExit,
  costAllocation,
  guarantees,
  loadArchitecture,
  loadLadder,
  parseArchitectureYaml,
  planBackfill,
  planMigration,
  resolveArchitecture,
  review,
  SECONDS_PER_MONTH,
  sloBudget,
  type ArchitectureSpec,
} from "../src/index";

const spec = (s: Omit<ArchitectureSpec, "name"> & { name?: string }): ArchitectureSpec => ({ name: "test", ...s });
const arch = (s: Omit<ArchitectureSpec, "name"> & { name?: string }) => loadArchitecture(spec(s));
const example = (name: string) => parseArchitectureYaml(readFileSync(join(__dirname, "../../../examples", `${name}.yaml`), "utf8")).arch!;

/** source (constant 1000/s) → kafka → Flink → alerts, a classic at-least-once path. */
const alerting = (flink: Record<string, string | number | boolean> = {}, alerts: Record<string, string | number | boolean> = {}) =>
  spec({
    components: {
      src: { type: "source.events", params: { rate: "1000/s", profile: "constant" } },
      topic: { type: "stream.kafka", params: { partitions: 12, retention: "3d" } },
      job: { type: "compute.flink", params: { parallelism: 4, throughputPerSlot: "1k/s", checkpointInterval: "60s", mtbf: "10d", ...flink } },
      out: { type: "stream.kafka", params: { partitions: 12 } },
      alerts: { type: "serving.alerts", params: { rateLimit: "100k/s", ...alerts } },
    },
    flows: ["src -> topic -> job", "job -> out", { from: "job", to: "alerts", fraction: "10%" }],
  });

describe("delivery guarantees", () => {
  it("counts checkpoint-replay duplicates in closed form (λ · interval/2 · restarts · fraction)", () => {
    const g = guarantees(loadArchitecture(alerting()));
    const d = g.destinations.find((x) => x.id === "alerts")!;
    const restarts = SECONDS_PER_MONTH / (10 * 86400);
    const expected = 1000 * 30 * restarts * 0.1;
    expect(d.duplicatesPerMonth).toBeCloseTo(expected, 0);
    expect(d.guarantee).toBe("at_least_once");
    expect(d.sideEffect).toBe(true);
    // The output topic receives the full replay.
    expect(g.destinations.find((x) => x.id === "out")!.duplicatesPerMonth).toBeCloseTo(expected * 10, 0);
  });

  it("transactional output removes duplicates into Kafka but not into side effects", () => {
    const g = guarantees(loadArchitecture(alerting({ outputGuarantee: "exactly_once" })));
    expect(g.destinations.find((x) => x.id === "out")!.guarantee).toBe("exactly_once");
    expect(g.destinations.find((x) => x.id === "alerts")!.guarantee).toBe("at_least_once");
  });

  it("idempotent writes absorb duplicates (effectively-once)", () => {
    const d = guarantees(loadArchitecture(alerting({}, { writes: "idempotent" }))).destinations.find((x) => x.id === "alerts")!;
    expect(d.guarantee).toBe("effectively_once");
    expect(d.visibleDuplicatesPerMonth).toBe(0);
    expect(d.duplicatesPerMonth).toBeGreaterThan(0);
  });

  it("flags CDC updates reordered by a standard queue before a last-write-wins store; FIFO fixes it", () => {
    const s = (fifo: boolean) =>
      spec({
        components: {
          db: { type: "source.cdc", params: { rate: "200/s" } },
          dbz: { type: "ingest.debezium" },
          q: { type: "queue.sqs", params: { fifo } },
          fn: { type: "compute.lambda" },
          table: { type: "storage.nosql" },
        },
        flows: ["db -> dbz -> q -> fn -> table"],
      });
    const bad = guarantees(loadArchitecture(s(false))).destinations.find((x) => x.id === "table")!;
    expect(bad.ordering.required).toBe(true);
    expect(bad.ordering.staleOverwrite).toBe(true);
    expect(bad.ordering.brokenAt).toBe("q");
    const rv = review(loadArchitecture(s(false)));
    const f = rv.findings.find((x) => x.rule === "ordering-stale-overwrite")!;
    expect(f.fix?.patches[0]).toMatchObject({ component: "q", param: "fifo", value: true });
    const good = guarantees(loadArchitecture(s(true))).destinations.find((x) => x.id === "table")!;
    expect(good.ordering.preserved).toBe(true);
  });

  it("review fixes duplicate side effects", () => {
    const s = alerting();
    const rv = review(loadArchitecture(s));
    const f = rv.findings.find((x) => x.rule === "duplicate-side-effects" && x.component === "alerts")!;
    expect(f.severity).toBe("high");
    const fixed = review(loadArchitecture(applyPatches(s, f.fix!.patches)));
    expect(fixed.findings.some((x) => x.rule === "duplicate-side-effects" && x.component === "alerts")).toBe(false);
  });
});

/** source (constant 1000/s) → topic → service with capacity 2000/s (ρ = 0.5). */
const half = spec({
  settings: { headroom: "80%" },
  components: {
    src: { type: "source.events", params: { rate: "1000/s", profile: "constant", recordSize: "1KB" } },
    topic: { type: "stream.kafka", params: { partitions: 8, retention: "12h" } },
    svc: { type: "compute.k8s_service", params: { replicas: 2, concurrencyPerReplica: 1, serviceTime: "1ms", autoscale: false } },
    db: { type: "storage.postgres" },
  },
  flows: ["src -> topic -> svc -> db"],
  slos: { lat: { type: "latency", from: "src", to: "db", percentile: "p99", threshold: "5s" } },
});

describe("load ladder and SLO budget", () => {
  it("finds the saturation multiplier 1/ρ", () => {
    const l = loadLadder(loadArchitecture(half));
    const svc = l.breaks.find((b) => b.component === "svc")!;
    expect(svc.multiplier).toBeGreaterThan(1.95);
    expect(svc.multiplier).toBeLessThan(2.05);
    expect(svc.warnAt).toBeCloseTo(1.6, 1);
    expect(l.breaks[0].component).toBe("svc");
    expect(l.maxSustainable).toBeLessThanOrEqual(svc.multiplier + 1e-9);
    // cost grows with traffic
    expect(l.points[l.points.length - 1].monthlyCost).toBeGreaterThan(l.points[0].monthlyCost);
  });

  it("splits a latency SLO into hops that add up to the path mean", () => {
    const a = loadArchitecture(half);
    const b = sloBudget(a, "lat");
    const peak = analyze(a, { load: "peak" });
    const path = peak.paths.find((p) => p.slo === "lat")!;
    expect(b.items.reduce((s, x) => s + x.seconds, 0)).toBeCloseTo(path.mean, 6);
    for (const it of b.items) if (it.without !== undefined) expect(it.without).toBeLessThanOrEqual(b.value + 1e-9);
  });
});

describe("cost allocation", () => {
  it("allocates every unit of cost to data products", () => {
    for (const name of ["realtime-fraud", "batch-elt", "selfhosted-saas"]) {
      const r = costAllocation(example(name));
      const sum = r.products.reduce((s, p) => s + p.cost, 0);
      expect(Math.abs(sum - r.total) / r.total).toBeLessThan(1e-9);
    }
  });

  it("splits a shared topic by the records each consumer reads", () => {
    const a = arch({
      components: {
        src: { type: "source.events", params: { rate: "1000/s", profile: "constant" } },
        k: { type: "stream.kafka" },
        a: { type: "serving.app" },
        b: { type: "serving.app" },
      },
      flows: ["src -> k", { from: "k", to: "a", fraction: "75%" }, { from: "k", to: "b", fraction: "25%" }],
    });
    const r = costAllocation(a);
    const pa = r.products.find((p) => p.id === "a")!;
    const pb = r.products.find((p) => p.id === "b")!;
    const kCost = r.effective.find((x) => x.id === "k")!.effective;
    const own = (id: string) => r.effective.find((x) => x.id === id)?.effective ?? 0;
    expect(pa.cost - own("a")).toBeCloseTo(kCost * 0.75, 6);
    expect(pb.cost - own("b")).toBeCloseTo(kCost * 0.25, 6);
  });

  it("reports business unit costs from settings.units", () => {
    const a = loadArchitecture({ ...half, settings: { ...half.settings, units: { customers: 1000 } } });
    const r = costAllocation(a);
    expect(r.units.find((u) => u.per === "customer")!.value).toBeCloseTo(r.total / 1000, 9);
  });
});

describe("backfill planner", () => {
  it("uses exactly the spare capacity under the headroom target (0.8·μ − λ)", () => {
    const a = loadArchitecture(half);
    const p = planBackfill(a, { from: "topic", history: 86400 });
    const svc = analyze(a, { load: "peak" }).byId.get("svc")!;
    const spare = 0.8 * svc.mu - svc.lambdaIn;
    expect(p.records).toBeCloseTo(1000 * 86400, -2);
    expect(p.safe.rate).toBeGreaterThan(spare * 0.99);
    expect(p.safe.rate).toBeLessThan(spare * 1.01);
    expect(p.safe.duration).toBeCloseTo(p.records / p.safe.rate, 6);
    expect(p.max.rate).toBeGreaterThan((svc.mu - svc.lambdaIn) * 0.98);
    expect(p.safe.limitedBy).toBe("svc");
    expect(p.max.rate).toBeGreaterThan(p.safe.rate);
    expect(p.boost?.knob).toBe("replicas");
  });

  it("warns when the history is older than the topic keeps", () => {
    const p = planBackfill(loadArchitecture(half), { from: "topic", history: 3 * 86400 });
    expect(p.warnings.join(" ")).toMatch(/keeps only 12h/);
  });
});

describe("cloud exit and migration", () => {
  it("builds a valid self-hosted twin that places every self-hostable component", () => {
    const a = example("realtime-fraud");
    const ex = cloudExit(a, { provider: "hetzner" });
    const r = resolveArchitecture(ex.spec);
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    const t = r.arch!;
    expect(ex.servers.length).toBeGreaterThanOrEqual(2);
    for (const c of t.components) {
      if (c.type.kind === "source" || c.type.model.host || !c.profile || (c.profile.hostAgent && c.type.family === "ops")) continue;
      if (c.preset?.cloud === "saas") continue;
      expect(c.host, `${c.id} placed`).toBeDefined();
    }
    // Stores holding data get offsite backups.
    expect(t.components.some((c) => c.typeId === "ops.backup" && c.params.of === "risk_db")).toBe(true);
    // Same SLOs still hold on the self-hosted design.
    expect(analyze(t, { load: "peak" }).slos.filter((s) => s.type !== "cost").every((s) => s.pass)).toBe(true);
  });

  it("plans phases in dependency order with a break-even month", () => {
    const a = example("realtime-fraud");
    const t = resolveArchitecture(cloudExit(a).spec).arch!;
    const m = planMigration(a, t, { engineers: 2 });
    expect(m.monthlySavings).toBeGreaterThan(0);
    const kinds = m.phases.map((p) => p.kind);
    expect(kinds[0]).toBe("foundation");
    expect(kinds[kinds.length - 1]).toBe("decommission");
    for (let i = 1; i < m.phases.length; i++) expect(m.phases[i].startWeek).toBe(m.phases[i - 1].startWeek + m.phases[i - 1].weeks);
    expect(m.breakEvenMonth).toBeGreaterThan(0);
    const be = m.timeline[m.breakEvenMonth! - 1];
    expect(be.cumulativeMigrate).toBeLessThanOrEqual(be.cumulativeStay);
    expect(m.oneOff.labour).toBeGreaterThan(0);
  });

  it("finds nothing to migrate between identical designs", () => {
    const a = example("selfhosted-saas");
    const m = planMigration(a, a);
    expect(m.phases).toHaveLength(0);
    expect(m.summary).toMatch(/nothing to migrate/);
  });
});
