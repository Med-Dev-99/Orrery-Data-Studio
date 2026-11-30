import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyze, analyzeHosting, getHostPlan, listPresets, loadArchitecture, parseArchitectureYaml, resolveArchitecture, review, simulate, SECONDS_PER_MONTH } from "../src";

const server = (extra: Record<string, unknown> = {}) => ({
  type: "hosting.server",
  params: { plan: "custom", vcpu: 4, memoryGb: 64, diskGb: 500, dedicatedCpu: true, systemCpu: 0, systemMemoryGb: 0, monthlyPrice: 50, trafficTb: 1000, ...extra },
});

const container = (host: string, cpu: number, extra: Record<string, unknown> = {}) => ({
  type: "docker.container",
  host,
  params: { replicas: 1, concurrencyPerReplica: 10, serviceTime: "10ms", hostCpu: cpu, hostMemory: 1, onFull: "drop", ...extra },
});

const source = (rate: string) => ({ type: "source.events", params: { rate, profile: "constant", burstiness: 0 } });

describe("servers: CPU contention", () => {
  // Two services that each want all 4 vCPU at full load share a 4 vCPU server: each gets half (closed form
  // factor = available / Σ demand = 4 / (4 + 4)).
  const spec = {
    name: "contention",
    components: { box: server(), a_src: source("1000/s"), b_src: source("1000/s"), a: container("box", 4), b: container("box", 4) },
    flows: ["a_src -> a", "b_src -> b"],
  };
  const arch = loadArchitecture(spec);

  it("analytic tier halves both residents' capacity", () => {
    const a = analyze(arch, { load: "avg" });
    expect(a.byId.get("a")!.cpuFactor).toBeCloseTo(0.5, 6);
    expect(a.byId.get("a")!.mu).toBeCloseTo(500, 3);
    expect(a.contention[0].demand).toBeCloseTo(8, 6);
  });

  it("simulator serves half the offered load on each", () => {
    const r = simulate(arch, { horizon: 3600, tick: 5, deterministic: true });
    for (const id of ["a", "b"]) {
      const n = r.nodes.find((x) => x.id === id)!;
      expect(n.inRecords / 3600).toBeCloseTo(1000, 0);
      expect(n.outRecords / 3600).toBeGreaterThan(475);
      expect(n.outRecords / 3600).toBeLessThan(525);
    }
    const box = r.nodes.find((x) => x.id === "box")!;
    expect(box.server!.minFactor).toBeCloseTo(0.5, 2);
  });

  it("no contention when residents leave room for each other", () => {
    const quiet = loadArchitecture({ ...spec, components: { ...spec.components, a_src: source("100/s"), b_src: source("100/s") } });
    const a = analyze(quiet, { load: "avg" });
    expect(a.byId.get("a")!.cpuFactor).toBeUndefined();
    // demand = 2 × 4 × (0.05 + 0.95 × 0.1)
    expect(a.contention[0].demand).toBeCloseTo(2 * 4 * (0.05 + 0.95 * 0.1), 6);
  });
});

describe("servers: costs", () => {
  it("a hosted component's own price is replaced by the server's", () => {
    const base = { name: "cost", components: { src: source("10/s"), db: { type: "postgres.self_hosted", params: { storageGb: 100 } } }, flows: ["src -> db"] };
    const cloud = analyze(loadArchitecture(base), { load: "avg" });
    expect(cloud.costByComponent.db).toBeGreaterThan(50);
    const hosted = analyze(loadArchitecture({ ...base, components: { ...base.components, box: server(), db: { ...base.components.db, host: "box" } } }), { load: "avg" });
    expect(hosted.costByComponent.db).toBe(0);
    expect(hosted.costByComponent.box).toBeCloseTo(50, 6);
  });

  it("labour is priced at settings.labourRate", () => {
    const spec = { name: "labour", settings: { labourRate: 100 }, components: { box: server({ opsHours: 2 }), src: source("10/s"), db: { type: "postgres.self_hosted", host: "box" } }, flows: ["src -> db"] };
    const a = analyze(loadArchitecture(spec), { load: "avg" });
    expect(a.costByComponent.box).toBeCloseTo(50 + 2 * 100, 6);
    expect(a.costByComponent.db).toBeCloseTo(2 * 100, 6); // postgres profile: 2 h/month
  });

  // Responses of 1 MB at 1 req/s leave the server: 1e6 × 2.628e6 s = 2.628 TB/month, 1 TB included, $10/TB.
  it("traffic beyond the quota is billed (analytic = simulated)", () => {
    const spec = {
      name: "egress",
      components: { box: server({ trafficTb: 1, overagePerTb: 10 }), users: source("1/s"), proxy: { type: "caddy", host: "box", params: { responseSize: "1MB" } } },
      flows: ["users -> proxy"],
    };
    const arch = loadArchitecture(spec);
    const expected = ((1e6 * SECONDS_PER_MONTH) / 1e12 - 1) * 10;
    const a = analyze(arch, { load: "avg" });
    expect(a.costByComponent.box - 50).toBeCloseTo(expected, 4);
    const r = simulate(arch, { horizon: 86400, deterministic: true });
    expect(r.costByComponent.box - 50).toBeCloseTo(expected, 0);
    expect(analyzeHosting(arch).servers[0].overageMonthly).toBeCloseTo(expected, 4);
  });

  it("the self-hosted example's analytic and simulated monthly costs agree", () => {
    const arch = parseArchitectureYaml(readFileSync(join(__dirname, "../../../examples/selfhosted-saas.yaml"), "utf8")).arch!;
    const a = analyze(arch, { load: "avg" });
    const r = simulate(arch, { deterministic: true });
    expect(Math.abs(r.monthlyCost - a.monthlyCost) / a.monthlyCost).toBeLessThan(0.02);
  });
});

describe("servers: failures", () => {
  it("memory overcommit gets the biggest container OOM-killed", () => {
    const spec = {
      name: "oom",
      components: { box: server({ memoryGb: 4 }), s1: source("500/s"), s2: source("500/s"), big: container("box", 1, { hostMemory: 3 }), small: container("box", 1, { hostMemory: 2 }) },
      flows: ["s1 -> big", "s2 -> small"],
    };
    const arch = loadArchitecture(spec);
    const r = simulate(arch, { horizon: 1800, tick: 5, deterministic: true });
    expect(r.events.some((e) => e.component === "big" && e.message.includes("OOM-killed"))).toBe(true);
    expect(r.nodes.find((n) => n.id === "box")!.server!.oomKills).toBeGreaterThan(0);
    expect(review(arch).findings.some((f) => f.rule === "host-memory-overcommit" && f.severity === "critical")).toBe(true);
  });

  it("a server outage takes every resident down for its duration", () => {
    const spec = {
      name: "outage",
      components: { box: server(), src: source("100/s"), svc: container("box", 1) },
      flows: ["src -> svc"],
      scenarios: { down: { incidents: [{ type: "outage", target: "box", at: "1h", duration: "20m" }] } },
    };
    const r = simulate(loadArchitecture(spec), { scenario: "down", horizon: 3 * 3600, tick: 10, deterministic: true });
    const svc = r.nodes.find((n) => n.id === "svc")!;
    expect(svc.downSeconds).toBeGreaterThanOrEqual(1190);
    expect(svc.downSeconds).toBeLessThanOrEqual(1210);
  });

  it("managed products cannot be placed on a server", () => {
    const res = resolveArchitecture({ name: "x", components: { box: server(), db: { type: "aws.rds_postgres", host: "box" } } });
    expect(res.arch).toBeUndefined();
    expect(res.issues.some((i) => i.path === "components.db.host" && i.message.includes("managed service"))).toBe(true);
  });

  it("placing on something that is not a server is an error", () => {
    const res = resolveArchitecture({ name: "x", components: { k: { type: "k3s" }, db: { type: "postgres.self_hosted", host: "k" } } });
    expect(res.issues.some((i) => i.severity === "error" && i.path.startsWith("components.db"))).toBe(true);
  });
});

describe("servers: data protection and review", () => {
  const withDb = (extra: Record<string, unknown> = {}, flows: string[] = ["src -> api -> db"]) => ({
    name: "dr",
    components: { box: server(), src: source("50/s"), api: container("box", 1), db: { type: "postgres.self_hosted", host: "box", params: { storageGb: 100 } }, ...extra },
    flows,
  });

  it("flags a self-hosted database without backup, with a fix", () => {
    const r = review(loadArchitecture(withDb()));
    const f = r.findings.find((x) => x.rule === "no-backup" && x.component === "db");
    expect(f?.severity).toBe("critical");
    expect(f?.fix?.patches[0].op).toBe("addComponent");
  });

  // dataSize derives from storageGb (60% used): 60 GB. RTO = provision 30 min + 60e9 / 120e6 s.
  it("computes RPO/RTO from schedule, size and restore throughput", () => {
    const arch = loadArchitecture(withDb({ b2: { type: "backblaze.b2", params: { initialSize: 0 } }, bk: { type: "restic", host: "box", params: { of: "db", destination: "b2" } } }));
    expect(arch.byId.get("bk")!.params.dataSize).toBeCloseTo(60e9, 0);
    const p = analyzeHosting(arch).protection.find((x) => x.component === "db")!;
    expect(p.rto).toBeCloseTo(1800 + 60e9 / 120e6, 3);
    expect(p.rpo).toBeCloseTo(86400 + (60e9 * 0.05) / 60e6 + 30, 3);
    expect(p.offsite).toBe(true);
    expect(review(arch).findings.some((x) => x.rule === "no-backup")).toBe(false);
  });

  it("flags a database reachable straight from the internet", () => {
    const r = review(loadArchitecture(withDb({}, ["src -> db"])));
    expect(r.findings.some((x) => x.rule === "public-datastore" && x.component === "db")).toBe(true);
  });

  it("suggests a cheaper plan of the same line for an oversized server", () => {
    const arch = loadArchitecture({ name: "big", components: { box: { type: "hetzner.cloud_cx", params: { plan: "hetzner.cx53" } }, src: source("20/s"), api: container("box", 0.5) }, flows: ["src -> api"] });
    const s = analyzeHosting(arch).servers[0];
    expect(s.suggestion?.plan).toBe("hetzner.cx23");
    expect(s.suggestion!.delta).toBeCloseTo(getHostPlan("hetzner.cx53")!.usdMonth - getHostPlan("hetzner.cx23")!.usdMonth, 6);
    expect(review(arch).findings.some((f) => f.rule === "host-oversized")).toBe(true);
  });

  it("projects when an append-only store fills the disk", () => {
    // 100 records/s × 1 KB into ClickHouse at 15% on disk: 1.296 GB/day.
    const arch = loadArchitecture({
      name: "grow",
      components: { box: server({ diskGb: 100 }), src: { type: "source.events", params: { rate: "100/s", recordSize: "1KB", profile: "constant" } }, ch: { type: "clickhouse", host: "box", params: { nodes: 1, hostDisk: 20 } } },
      flows: ["src -> ch"],
    });
    const s = analyzeHosting(arch).servers[0];
    expect(s.diskGrowthGbPerDay).toBeCloseTo((100 * 1000 * 0.15 * 86400) / 1e9, 6);
    expect(s.daysToDiskFull).toBeCloseTo(80 / s.diskGrowthGbPerDay, 6);
  });

  it("every server product resolves and simulates", () => {
    for (const p of listPresets().filter((x) => x.type === "hosting.server")) {
      const arch = loadArchitecture({ name: "p", components: { box: { type: p.id }, src: source("10/s"), api: container("box", 0.5) }, flows: ["src -> api"] });
      const a = analyze(arch, { load: "avg" });
      expect(a.costByComponent.box, p.id).toBeGreaterThanOrEqual(0);
    }
  });
});
