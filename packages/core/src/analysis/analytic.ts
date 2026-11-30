import { num, str } from "../catalog/common";
import { priceOf, SECONDS_PER_MONTH, HOURS_PER_MONTH } from "../catalog/prices";
import type { ResolvedArchitecture, ResolvedComponent, ResolvedScenario } from "../spec/types";
import { getScenario } from "../spec/resolve";
import { microLatency, nodeCapacity, type NodeCapacity } from "../engine/capacity";
import { propagateRates, type RateMap } from "../engine/flowrates";
import { allPaths, buildTopology, busiestInstanceShare, keyInfo, upstreamPartitions, type Topology } from "../engine/graph";
import { gammaQuantileMoments, uniformMoments } from "../engine/queueing";
import { scheduleOf } from "../engine/simulate";
import { activityMultiplier, effectiveTraffic, trafficStats } from "../engine/traffic";
import type { SloResult } from "../engine/types";
import { contention, hostTraffic, monthBytes, overageMonthly, serverSpec, type Contention, type HostTraffic } from "../hosting/model";
import { formatDuration, formatTimeOfDay } from "../units";

export type LoadLevel = "avg" | "peak";

export interface NodeAnalysis {
  id: string;
  label: string;
  type: string;
  kind: string;
  family: string;
  lambdaIn: number;
  bytesIn: number;
  lambdaOut: number;
  mu: number;
  rho: number;
  instances: number;
  servers: number;
  limitedBy: string;
  latencyMean: number;
  latencyVar: number;
  latencyP99: number;
  saturated: boolean;
  headroom: number;
  monthlyCost: number;
  partitions?: number;
  hotShare?: number;
  retention?: number;
  /** Downstream component whose backpressure caps this one (synchronous fan-out). */
  blockedBy?: string;
  /** Utilisation against the backpressure-coupled capacity. */
  rhoEffective: number;
  /** Capacity multiplier from CPU contention on the component's server (1 = none). */
  cpuFactor?: number;
  /** BI components: mean and p95 dashboard query latency on their warehouse at peak activity. */
  queryMean?: number;
  queryP95?: number;
  notes: string[];
}

export interface BatchAnalysis {
  id: string;
  period: number;
  scheduleLabel: string;
  start: number;
  end: number;
  duration: number;
  inputRecords: number;
  inputBytes: number;
  scannedBytes: number;
  readAmplification: number;
  costPerRun: number;
  failureReason?: string;
  pool?: string;
}

export interface PathLatency {
  slo?: string;
  from: string;
  to: string;
  path: string[];
  mean: number;
  variance: number;
  p50: number;
  p99: number;
  quantileValue: number;
  saturated: boolean;
}

export interface AnalyticResult {
  scenario: string;
  load: LoadLevel;
  multiplier: number;
  currency: string;
  nodes: NodeAnalysis[];
  byId: Map<string, NodeAnalysis>;
  batch: BatchAnalysis[];
  paths: PathLatency[];
  slos: SloResult[];
  monthlyCost: number;
  costByComponent: Record<string, number>;
  maxRho: number;
  bottleneck?: { id: string; rho: number; limitedBy: string };
  warnings: string[];
  rates: RateMap;
  /** Average-load rates (cost basis). */
  avgRates: RateMap;
  /** CPU contention on each server at this load level. */
  contention: Contention[];
}

export interface AnalyzeOptions {
  scenario?: string;
  load?: LoadLevel;
  /** Extra multiplier on every source (growth, what-if). */
  multiplier?: number;
  /** Internal: capacity multiplier per component from CPU contention on shared servers (second pass). */
  cpuFactor?: Map<string, number>;
  /**
   * Extra load replayed out of components (backfills): records/s and bytes/s added to what each emits, on top of
   * live traffic, at both load levels. Keyed by component id; `only` restricts it to flows towards one consumer.
   */
  inject?: Record<string, { records: number; bytes: number; only?: string }>;
}

/**
 * Instant steady-state analysis: flow balance, G/G/c queueing, batch timelines and monthly cost.
 * It is what the canvas evaluates on every edit and what the optimizer searches over; the simulator
 * then verifies dynamics (bursts, backlogs, autoscaling lag, failures, contention).
 */
export function analyze(arch: ResolvedArchitecture, opts: AnalyzeOptions = {}): AnalyticResult {
  const scenario = getScenario(arch, opts.scenario);
  const load: LoadLevel = opts.load ?? "peak";
  const extra = opts.multiplier ?? 1;
  const topo = buildTopology(arch);
  const prices = arch.settings.prices;
  const warnings: string[] = [];
  const mults = new Map<string, number>();
  const avgMults = new Map<string, number>();
  for (const c of arch.components) {
    if (c.type.kind !== "source") continue;
    const st = trafficStats(effectiveTraffic(c, scenario), scenario.horizon);
    mults.set(c.id, (load === "peak" ? st.peak : st.avg) * extra);
    avgMults.set(c.id, st.avg * extra);
  }
  const caps = new Map<string, NodeCapacity>();
  const capsMax = new Map<string, NodeCapacity>();
  const instancesOf = new Map<string, number>();
  const cpuFactor = opts.cpuFactor;
  const scaled = (c: ResolvedComponent, info: ReturnType<typeof capacityFor>) => {
    const f = cpuFactor?.get(c.id);
    if (f === undefined || f >= 1) return info;
    const sc = (n: NodeCapacity): NodeCapacity => ({ ...n, recordsPerSec: n.recordsPerSec * f, serviceTime: n.serviceTime / f, perInstance: n.perInstance !== undefined ? n.perInstance * f : undefined, limitedBy: `${n.limitedBy ?? "capacity"}, CPU-starved on ${c.host} (${Math.round(f * 100)}%)` });
    return { ...info, cap: sc(info.cap), capMax: sc(info.capMax) };
  };
  const capacityFn = (c: ResolvedComponent, inRec: number, inBytes: number) => {
    const info = scaled(c, capacityFor(arch, topo, c, inRec, inBytes));
    caps.set(c.id, info.cap);
    capsMax.set(c.id, info.capMax);
    instancesOf.set(c.id, info.instances);
    return info.capMax.recordsPerSec;
  };
  const inject = opts.inject;
  const extraOut = inject ? (c: ResolvedComponent) => inject[c.id] : undefined;
  const rates = propagateRates(arch, topo, (c) => c.type.model.source!.rate(c.params) * (mults.get(c.id) ?? 1), capacityFn, extraOut);
  // Average rates drive cost (you pay for the average day, you size for the peak).
  const avgCaps = new Map<string, number>();
  const avgRates = propagateRates(arch, topo, (c) => c.type.model.source!.rate(c.params) * (avgMults.get(c.id) ?? 1), (c, inRec, inBytes) => {
    const info = scaled(c, capacityFor(arch, topo, c, inRec, inBytes));
    avgCaps.set(c.id, info.instances);
    return info.capMax.recordsPerSec;
  }, extraOut);

  // Outbound traffic per server at average load (quota and overage are monthly).
  let trafficCache: Map<string, HostTraffic> | undefined;
  const traffic = () => (trafficCache ??= hostTraffic(arch, (id) => avgRates.edges.get(id)?.bytes ?? 0, (id) => avgRates.served.get(id) ?? 0));

  const nodes: NodeAnalysis[] = [];
  const byId = new Map<string, NodeAnalysis>();
  const costByComponent: Record<string, number> = {};
  const batch: BatchAnalysis[] = [];
  const batchById = new Map<string, BatchAnalysis>();

  // Batch timeline (deterministic, no contention).
  for (const id of topo.order) {
    const c = arch.byId.get(id)!;
    if (c.type.kind !== "batch") continue;
    const b = analyzeBatch(arch, topo, c, avgRates, batchById, warnings);
    batch.push(b);
    batchById.set(id, b);
  }

  for (const c of arch.components) {
    const k = c.type.kind;
    const lambdaIn = rates.inRecords.get(c.id) ?? 0;
    const bytesIn = rates.inBytes.get(c.id) ?? 0;
    const avgIn = avgRates.inRecords.get(c.id) ?? 0;
    const avgBytes = avgRates.inBytes.get(c.id) ?? 0;
    const notes: string[] = [];
    let mu = Infinity;
    let servers = 0;
    let instances = 0;
    let limitedBy = "";
    let latMean = 0;
    let latVar = 0;
    let partitions: number | undefined;
    let hotShare: number | undefined;
    let retention: number | undefined;
    let monthly = 0;
    if (k === "server" || k === "sink") {
      const cap = caps.get(c.id) ?? capacityFor(arch, topo, c, lambdaIn, bytesIn).cap;
      const capMax = capsMax.get(c.id) ?? cap;
      mu = capMax.recordsPerSec;
      servers = cap.servers;
      instances = instancesOf.get(c.id) ?? cap.instances ?? 1;
      limitedBy = (capMax.limitedBy ?? "").replace(/ warm instances \(scaling up\)/, " instances (autoscaling ceiling)");
      const micro = microLatency(cap, Math.min(lambdaIn, mu * 0.999));
      latMean = micro.mean;
      latVar = micro.variance;
      partitions = c.type.partitionedConsumer ? upstreamPartitions(arch, topo, c.id).partitions : undefined;
      hotShare = busiestInstanceShare(c, partitions ? Math.min(instances, partitions) : instances, partitions, keyInfo(arch, topo, c.id));
      const m = c.type.model;
      const avgInst = avgCaps.get(c.id) ?? instances;
      const served = Math.min(avgIn, mu);
      monthly += (m.hourly?.(c.params, { instances: avgInst, prices: c.prices }) ?? 0) * HOURS_PER_MONTH;
      monthly +=
        m.usage?.(c.params, {
          records: served * SECONDS_PER_MONTH,
          bytes: avgBytes * (avgIn > 0 ? served / avgIn : 0) * SECONDS_PER_MONTH,
          dt: SECONDS_PER_MONTH,
          jobs: (served * SECONDS_PER_MONTH) / cap.jobSize,
          busyServers: (served / Math.max(1e-9, mu)) * cap.servers,
          prices: c.prices,
        }) ?? 0;
    } else if (k === "log") {
      const lm = c.type.model.log!;
      const avgSize = bytesIn > 0 && lambdaIn > 0 ? bytesIn / lambdaIn : 1000;
      const ing = lm.ingest(c.params, { avgRecordSize: avgSize, prices: c.prices });
      const f = cpuFactor?.get(c.id) ?? 1;
      mu = ing.recordsPerSec * f;
      limitedBy = f < 1 ? `${ing.limitedBy}, CPU-starved on ${c.host} (${Math.round(f * 100)}%)` : ing.limitedBy;
      partitions = lm.partitions(c.params);
      retention = lm.retention(c.params);
      const pl = lm.produceLatency(c.params);
      const bw = uniformMoments(pl.batchWindow ?? 0);
      latMean = pl.mean + bw.mean;
      latVar = (pl.cv * pl.mean) ** 2 + bw.variance;
      const consumers = topo.outFlows.get(c.id) ?? [];
      const readCap = lm.readPerConsumer(c.params, { avgRecordSize: avgSize, consumers: Math.max(1, consumers.length), prices: c.prices });
      for (const f of consumers) {
        const consumerIn = rates.edges.get(f.id)?.records ?? 0;
        if (consumerIn > readCap) notes.push(`read limit per consumer (${Math.round(readCap)} rec/s) below ${f.to}'s demand`);
      }
      const repl = lm.replication(c.params);
      const initial = lm.initialBytes?.(c.params) ?? 0;
      // Typical month: retained data, capped at half a month of accumulation (same rule as the simulator).
      const stored = initial + avgBytes * repl * Math.min(retention, SECONDS_PER_MONTH / 2);
      monthly += (lm.hourly?.(c.params, c.prices) ?? 0) * HOURS_PER_MONTH;
      monthly += (stored / 1e9) * lm.storagePrice(c.params, c.prices);
      monthly += lm.writeCost?.(c.params, avgIn * SECONDS_PER_MONTH, avgBytes * SECONDS_PER_MONTH, c.prices) ?? 0;
      for (const f of consumers) {
        const e = avgRates.edges.get(f.id);
        if (e) monthly += lm.readCost?.(c.params, e.records * SECONDS_PER_MONTH, e.bytes * SECONDS_PER_MONTH, c.prices) ?? 0;
      }
    } else if (k === "batch") {
      const b = batchById.get(c.id)!;
      mu = Infinity;
      limitedBy = b.failureReason ?? `runs ${formatDuration(b.duration)} every ${formatDuration(b.period)}`;
      latMean = b.period / 2 + b.duration;
      latVar = uniformMoments(b.period).variance;
      monthly += b.costPerRun * (SECONDS_PER_MONTH / Math.max(60, b.period));
      monthly += (c.type.model.hourly?.(c.params, { instances: 1, prices: c.prices }) ?? 0) * HOURS_PER_MONTH;
      // ρ for a batch job = duration / period
      const rho = b.period > 0 ? b.duration / b.period : 0;
      if (rho >= 1) notes.push("runs take longer than their schedule period: runs overlap or are skipped");
    } else if (k === "pool") {
      monthly += poolMonthlyCost(arch, c, batch, c.prices);
      if (c.type.model.host) {
        const tr = traffic().get(c.id);
        if (tr) monthly += overageMonthly(serverSpec(c), monthBytes(tr.publicOut));
      }
    }
    // Cross-AZ / cross-region transfer, charged to the sender.
    for (const f of topo.outFlows.get(c.id) ?? []) {
      if (!(f.crossAz || f.crossRegion)) continue;
      const e = avgRates.edges.get(f.id);
      if (!e) continue;
      monthly += ((e.bytes * SECONDS_PER_MONTH) / 1e9) * priceOf(f.crossRegion ? "aws.transfer.inter_region.gb" : "aws.transfer.inter_az.gb", prices);
    }
    monthly *= num(c.params, "costFactor", 1) * arch.settings.fx;
    costByComponent[c.id] = monthly;
    const rho = k === "batch" ? (batchById.get(c.id)!.period > 0 ? batchById.get(c.id)!.duration / batchById.get(c.id)!.period : 0) : Number.isFinite(mu) && mu > 0 ? lambdaIn / mu : lambdaIn > 0 && mu === 0 ? Infinity : 0;
    const node: NodeAnalysis = {
      id: c.id,
      label: c.label,
      type: c.typeId,
      kind: k,
      family: c.type.family,
      lambdaIn,
      bytesIn,
      lambdaOut: rates.outRecords.get(c.id) ?? 0,
      mu,
      rho,
      instances,
      servers,
      limitedBy,
      latencyMean: latMean,
      latencyVar: latVar,
      latencyP99: gammaQuantileMoments(0.99, latMean, latVar),
      saturated: rho >= 1,
      headroom: rho > 0 ? 1 / rho : Infinity,
      rhoEffective: rho,
      cpuFactor: cpuFactor?.get(c.id),
      monthlyCost: monthly,
      partitions,
      hotShare,
      retention,
      notes,
    };
    const ql = queryLatencyFor(arch, c);
    if (ql) {
      node.queryMean = ql.mean;
      node.queryP95 = ql.p95;
    }
    nodes.push(node);
    byId.set(c.id, node);
  }

  // Backpressure coupling: a server cannot emit faster than its slowest synchronous downstream branch.
  const effMu = new Map<string, { mu: number; by?: string }>();
  for (let i = topo.order.length - 1; i >= 0; i--) {
    const id = topo.order[i];
    const c = arch.byId.get(id)!;
    const n = byId.get(id)!;
    if (c.type.kind !== "server" && c.type.kind !== "sink" && c.type.kind !== "source") continue;
    let mu = c.type.kind === "source" ? Infinity : n.mu;
    let by: string | undefined;
    if (str(c.params, "onFull", "backpressure") !== "drop") {
      const f0 = c.type.kind === "source" ? 1 : (1 - num(c.params, "errorRate", 0)) * num(c.params, "selectivity", 1);
      for (const f of topo.outFlows.get(id) ?? []) {
        if (f.port !== "out") continue;
        const child = effMu.get(f.to);
        if (!child) continue;
        const lim = child.mu / Math.max(1e-12, f0 * f.fraction);
        if (lim < mu) {
          mu = lim;
          by = child.by ?? f.to;
        }
      }
    }
    effMu.set(id, { mu, by });
    if (by && n.lambdaIn > 0) {
      n.blockedBy = by;
      n.rhoEffective = n.lambdaIn / Math.max(1e-9, mu);
      if (n.rhoEffective >= 1 && !n.saturated) n.notes.push(`held back by ${by}: it cannot absorb this output rate`);
    }
  }

  const paths: PathLatency[] = [];
  const slos: SloResult[] = [];
  const monthlyCost = Object.values(costByComponent).reduce((s, v) => s + v, 0);
  for (const s of arch.slos) {
    switch (s.type) {
      case "latency": {
        const ps = allPaths(topo, s.from!, s.to!).map((p) => pathLatency(p, byId, topo, s.quantile));
        const worst = ps.reduce<PathLatency | undefined>((w, p) => (!w || p.quantileValue > w.quantileValue ? p : w), undefined);
        if (worst) paths.push({ ...worst, slo: s.name });
        const v = worst?.quantileValue ?? Infinity;
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? `p${s.quantile * 100} latency ${s.from} → ${s.to}`,
          value: v,
          threshold: s.threshold,
          pass: v <= s.threshold,
          unit: "seconds",
          detail: worst
            ? worst.saturated
              ? `path ${worst.path.join(" → ")} is saturated at ${load} load: latency grows without bound`
              : `estimated p${s.quantile * 100} ${formatDuration(v)} on ${worst.path.join(" → ")}`
            : "no path",
        });
        break;
      }
      case "freshness": {
        const v = freshnessEstimate(s.target!, arch, topo, byId, batchById);
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? `data at ${s.target} never older than ${formatDuration(s.threshold)}`,
          value: v,
          threshold: s.threshold,
          pass: v <= s.threshold,
          unit: "seconds",
          detail: Number.isFinite(v) ? `worst staleness ≈ ${formatDuration(v)}` : "upstream saturated: data falls further behind",
        });
        break;
      }
      case "deadline": {
        const b = batchById.get(s.target!);
        const end = b ? b.end % 86400 : Infinity;
        const failed = !!b?.failureReason;
        const v = failed ? Infinity : end;
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? `${s.target} finished by ${formatTimeOfDay(s.threshold)}`,
          value: v,
          threshold: s.threshold,
          pass: !failed && end <= s.threshold,
          unit: "time",
          detail: failed ? `fails: ${b!.failureReason}` : b ? `estimated finish ${formatTimeOfDay(end)} (start ${formatTimeOfDay(b.start % 86400)}, ${formatDuration(b.duration)})` : "not a batch job",
        });
        break;
      }
      case "data_loss": {
        const sat = nodes.filter((n) => n.saturated && (n.kind === "server" || n.kind === "sink"));
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? "no data loss",
          value: sat.length,
          threshold: s.threshold,
          pass: sat.length === 0,
          unit: "records",
          detail: sat.length ? `saturated at ${load} load: ${sat.map((n) => n.id).join(", ")} (backlogs grow until buffers/retention are exceeded)` : "no component saturated at this load",
        });
        break;
      }
      case "cost":
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? `monthly cost ≤ ${s.threshold}`,
          value: monthlyCost,
          threshold: s.threshold,
          pass: monthlyCost <= s.threshold,
          unit: "money",
          detail: `projected ${Math.round(monthlyCost)} ${arch.settings.currency}/month`,
        });
        break;
      case "query_latency": {
        const n = byId.get(s.target!);
        const v = n?.queryMean !== undefined ? (Number.isFinite(n.queryMean) ? -Math.log(1 - s.quantile) * n.queryMean : Infinity) : 0;
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? `p${s.quantile * 100} query latency on ${s.target}`,
          value: v,
          threshold: s.threshold,
          pass: v <= s.threshold,
          unit: "seconds",
          detail: Number.isFinite(v) ? `estimated p${s.quantile * 100} ${formatDuration(v)} at peak activity (no batch contention)` : "warehouse saturated by dashboard queries",
        });
        break;
      }
      case "availability":
        slos.push({
          name: s.name,
          type: s.type,
          description: s.description ?? `${s.target} availability`,
          value: 1,
          threshold: s.threshold,
          pass: true,
          unit: "ratio",
          detail: "evaluated by simulation (needs incidents/failures)",
        });
        break;
    }
  }

  let bottleneck: AnalyticResult["bottleneck"];
  let maxRho = 0;
  for (const n of nodes) {
    if (n.kind === "pool" || n.kind === "source") continue;
    if (n.rho > maxRho) {
      maxRho = n.rho;
      bottleneck = { id: n.id, rho: n.rho, limitedBy: n.limitedBy };
    }
  }
  // Shared servers: residents compete for vCPUs. Measure demand at this load level from the uncontended
  // utilisations, then redo the analysis once with every resident's capacity scaled by its server's share.
  const utilOf = (c: ResolvedComponent) => {
    const n = byId.get(c.id);
    if (!n) return 0;
    const nominal = cpuFactor?.get(c.id) ? n.rho * cpuFactor.get(c.id)! : n.rho;
    return Number.isFinite(nominal) ? nominal : 1;
  };
  const cont = contention(arch, utilOf);
  if (!cpuFactor && [...cont.values()].some((x) => x.factor < 0.999)) {
    const factors = new Map<string, number>();
    for (const c of arch.components) {
      const x = c.host ? cont.get(c.host) : undefined;
      if (x && x.factor < 0.999) factors.set(c.id, x.factor);
    }
    return analyze(arch, { ...opts, cpuFactor: factors });
  }
  for (const n of nodes) {
    if (n.cpuFactor !== undefined && n.cpuFactor < 1) n.notes.push(`CPU contention on ${arch.byId.get(n.id)?.host}: runs at ${Math.round(n.cpuFactor * 100)}% speed`);
  }

  return {
    scenario: scenario.name,
    load,
    multiplier: extra,
    currency: arch.settings.currency,
    nodes,
    byId,
    batch,
    paths,
    slos,
    monthlyCost,
    costByComponent,
    maxRho,
    bottleneck,
    warnings,
    rates,
    avgRates,
    contention: [...cont.values()],
  };
}

/**
 * Capacity at steady state. Autoscaled components settle at the replica count the load needs (`cap`, used for
 * latency and cost) and are judged against what they can reach at their ceiling (`capMax`, used for saturation).
 */
export function capacityFor(arch: ResolvedArchitecture, topo: Topology, c: ResolvedComponent, inRec: number, inBytes: number): { cap: NodeCapacity; capMax: NodeCapacity; instances: number } {
  const avgSize = inRec > 0 ? inBytes / inRec : 1000;
  const up = c.type.partitionedConsumer ? upstreamPartitions(arch, topo, c.id).partitions : undefined;
  const key = keyInfo(arch, topo, c.id);
  const m = c.type.model;
  const auto = m.autoscale?.(c.params);
  let instances = m.instances?.(c.params) ?? 1;
  if (auto) {
    const one = nodeCapacity(c, { avgRecordSize: avgSize, instances: 1, upstreamPartitions: up, arrivalRate: inRec });
    const per = Math.max(1e-9, one.perInstance ?? one.recordsPerSec);
    const target = auto.target >= 1 ? 1 : auto.target;
    instances = Math.min(auto.max, Math.max(auto.min, Math.ceil(inRec / (per * target) - 1e-9)));
  }
  const factor = Math.max(1, num(c.params, "parallelizationFactor", 1));
  const effInst = up ? Math.min(instances, up * factor) : instances;
  const hot = busiestInstanceShare(c, effInst, up, key);
  const cap = nodeCapacity(c, { avgRecordSize: avgSize, instances: auto ? instances : undefined, upstreamPartitions: up, hotShare: hot, arrivalRate: inRec });
  if (!auto) return { cap, capMax: cap, instances };
  const maxInst = up ? Math.min(auto.max, up * factor) : auto.max;
  const hotMax = busiestInstanceShare(c, maxInst, up, key);
  const capMax = nodeCapacity(c, { avgRecordSize: avgSize, instances: auto.max, upstreamPartitions: up, hotShare: hotMax, arrivalRate: inRec });
  return { cap, capMax, instances };
}

function analyzeBatch(arch: ResolvedArchitecture, topo: Topology, c: ResolvedComponent, rates: RateMap, prior: Map<string, BatchAnalysis>, warnings: string[]): BatchAnalysis {
  const prices = c.prices;
  const parents = nearestBatchParents(arch, topo, c.id);
  const sch = scheduleOf(c);
  let period: number;
  let start: number;
  let label: string;
  if (sch) {
    period = sch.every;
    start = sch.offset;
    label = sch.label;
  } else if (parents.length) {
    const ps = parents.map((p) => prior.get(p)!).filter(Boolean);
    period = ps.length ? Math.min(...ps.map((p) => p.period)) : 86400;
    start = ps.length ? Math.max(...ps.map((p) => p.end)) : 0;
    label = `after ${parents.join(", ")}`;
  } else {
    period = 86400;
    start = 0;
    label = "@daily (default)";
  }
  const inRec = (rates.inRecords.get(c.id) ?? 0) * period;
  const inBytes = (rates.inBytes.get(c.id) ?? 0) * period;
  let readAmp = 1;
  for (const f of topo.inFlows.get(c.id) ?? []) {
    const up = arch.byId.get(f.from)!;
    if (up.type.kind !== "log") continue;
    const amp = up.type.model.log!.readAmplification?.(up.params, rates.inBytes.get(up.id) ?? 0) ?? 1;
    readAmp = Math.max(readAmp, amp);
  }
  const bm = c.type.model.batch!;
  const poolId = bm.poolParam ? str(c.params, bm.poolParam, "") : "";
  const pool = poolId ? arch.byId.get(poolId) : undefined;
  const wm = pool?.type.model.warehouse;
  const observedOn = str(c.params, "observedOn", "");
  const w = bm.work(c.params, { records: inRec, bytes: inBytes }, {
    resourceThroughput: wm ? wm.clusterThroughput(pool!.params) : undefined,
    refThroughput: wm && observedOn ? wm.throughputAtSize(pool!.params, observedOn) : undefined,
    readAmplification: readAmp,
    prices,
  });
  const orchId = str(c.params, "orchestrator", "");
  const orch = orchId ? arch.byId.get(orchId) : undefined;
  const startLatency = orch?.type.model.orchestrator?.startLatency(orch.params) ?? 0;
  const duration = startLatency + w.overhead + w.seconds;
  const failureReason = bm.deterministicFailure?.(c.params, { records: inRec, bytes: inBytes });
  let costPerRun = 0;
  if (!wm) costPerRun += bm.runCost?.(c.params, w.overhead + w.seconds, prices) ?? 0;
  if (wm) costPerRun += (w.scannedBytes / 2 ** 40) * wm.perTiBScanned(pool!.params, pool!.prices);
  costPerRun += c.type.model.usage?.(c.params, { records: inRec, bytes: inBytes, dt: 0, jobs: 1, busyServers: 0, prices }) ?? 0;
  if (duration > period) warnings.push(`${c.id}: a run (${formatDuration(duration)}) is longer than its period (${formatDuration(period)})`);
  return {
    id: c.id,
    period,
    scheduleLabel: label,
    start,
    end: start + duration,
    duration,
    inputRecords: inRec,
    inputBytes: inBytes,
    scannedBytes: w.scannedBytes,
    readAmplification: readAmp,
    costPerRun,
    failureReason,
    pool: poolId || undefined,
  };
}

export function nearestBatchParents(arch: ResolvedArchitecture, topo: Topology, id: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const stack = (topo.inFlows.get(id) ?? []).map((f) => f.from);
  while (stack.length) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    const c = arch.byId.get(n)!;
    if (c.type.kind === "batch") out.add(n);
    else if (c.type.kind !== "source") stack.push(...(topo.inFlows.get(n) ?? []).map((f) => f.from));
  }
  return [...out];
}

function poolMonthlyCost(arch: ResolvedArchitecture, c: ResolvedComponent, batch: BatchAnalysis[], prices: Record<string, number>): number {
  const m = c.type.model;
  const fixed = (m.poolHourly?.(c.params, prices) ?? 0) * HOURS_PER_MONTH;
  const wm = m.warehouse;
  // Orchestrators and passive platforms (catalogs, observability) only carry fixed costs.
  if (m.orchestrator || !wm) return fixed;
  const p = c.params;
  const hourly = wm.clusterHourly(p, prices);
  const S = wm.autoSuspend(p);
  // Awake time from batch runs on this warehouse (per day), each extended by the auto-suspend tail.
  let batchAwakePerDay = 0;
  for (const b of batch) {
    if (b.pool !== c.id) continue;
    const runsPerDay = 86400 / Math.max(60, b.period);
    batchAwakePerDay += runsPerDay * (b.duration + Math.max(wm.minBillSeconds - b.duration, 0));
  }
  // Batch jobs running back-to-back share one resume; add one suspend tail per schedule window.
  const schedules = new Set(batch.filter((b) => b.pool === c.id).map((b) => b.period));
  for (const period of schedules) batchAwakePerDay += (86400 / Math.max(60, period)) * S;
  // Query-driven awake time: sample a week of activity.
  let queryAwake = 0;
  let scanPerMonth = 0;
  const sinks = arch.components.filter((x) => x.type.model.queries && str(x.params, x.type.model.queries.poolParam, "") === c.id);
  if (sinks.length) {
    let total = 0;
    let n = 0;
    for (let t = 0; t < 7 * 86400; t += 900) {
      let qps = 0;
      for (const s of sinks) qps += s.type.model.queries!.queriesPerSec(s.params) * activityMultiplier(s.type.model.queries!.profile(s.params), t);
      total += S > 0 ? 1 - Math.exp(-qps * S) : 0;
      n++;
    }
    queryAwake = (total / n) * 86400;
    for (const s of sinks) {
      const q = s.type.model.queries!;
      scanPerMonth += q.queriesPerSec(s.params) * SECONDS_PER_MONTH * q.scanBytes(s.params);
    }
  }
  const awakePerDay = Math.min(86400, batchAwakePerDay + queryAwake * (1 - batchAwakePerDay / 86400));
  const units = wm.minUnits(p);
  const always = wm.alwaysOnUnits(p);
  const billedUnitHoursPerDay = Math.max(always * 24, (units * awakePerDay) / 3600);
  return fixed + billedUnitHoursPerDay * hourly * (SECONDS_PER_MONTH / 86400) + (scanPerMonth / 2 ** 40) * wm.perTiBScanned(p, prices);
}

function pathLatency(path: string[], byId: Map<string, NodeAnalysis>, topo: Topology, q: number): PathLatency {
  let mean = 0;
  let variance = 0;
  let saturated = false;
  for (let i = 0; i < path.length; i++) {
    const n = byId.get(path[i])!;
    if (n.kind !== "source") {
      mean += n.latencyMean;
      variance += n.latencyVar;
      if ((n.saturated || n.rhoEffective >= 1) && n.kind !== "batch") saturated = true;
    }
    if (i > 0) {
      const f = (topo.outFlows.get(path[i - 1]) ?? []).find((fl) => fl.to === path[i]);
      if (f) mean += f.latency;
    }
  }
  const value = saturated ? Infinity : gammaQuantileMoments(q, mean, variance);
  return {
    from: path[0],
    to: path[path.length - 1],
    path,
    mean,
    variance,
    p50: saturated ? Infinity : gammaQuantileMoments(0.5, mean, variance),
    p99: saturated ? Infinity : gammaQuantileMoments(0.99, mean, variance),
    quantileValue: value,
    saturated,
  };
}

function freshnessEstimate(target: string, arch: ResolvedArchitecture, topo: Topology, byId: Map<string, NodeAnalysis>, batchById: Map<string, BatchAnalysis>): number {
  const sources = topo.sourcesUpstream.get(target) ?? [];
  let worst = 0;
  for (const s of sources) {
    for (const p of allPaths(topo, s, target, 16)) {
      // Worst alignment: data just misses every scheduled stage (waits a full period at each),
      // plus the duration of every batch stage and the p99 of every streaming hop.
      let age = 0;
      for (const id of p) {
        const n = byId.get(id)!;
        if (n.kind === "batch") {
          const b = batchById.get(id)!;
          if (scheduleOf(arch.byId.get(id)!)) age += b.period;
          age += b.duration;
        } else if (n.kind !== "source") {
          if (n.saturated) return Infinity;
          age += n.latencyP99;
        }
        if (id === target) break;
      }
      worst = Math.max(worst, age);
    }
  }
  return worst;
}

/** Dashboard query latency on the referenced warehouse at peak user activity (processor sharing, multi-cluster aware). */
function queryLatencyFor(arch: ResolvedArchitecture, c: ResolvedComponent): { mean: number; p95: number } | undefined {
  const q = c.type.model.queries;
  if (!q) return undefined;
  const whId = str(c.params, q.poolParam, "");
  const wh = whId ? arch.byId.get(whId) : undefined;
  const wm = wh?.type.model.warehouse;
  if (!wm) return undefined;
  let peakActivity = 0;
  for (let t = 0; t < 7 * 86400; t += 900) peakActivity = Math.max(peakActivity, activityMultiplier(q.profile(c.params), t));
  const qps = q.queriesPerSec(c.params) * peakActivity;
  const work = q.scanBytes(c.params) / Math.max(1, wm.clusterThroughput(wh!.params));
  let units = wm.minUnits(wh!.params);
  while (units < wm.maxUnits(wh!.params) && (qps * work) / units > 0.75) units++;
  const rho = (qps * work) / units;
  const mean = rho >= 1 ? Infinity : work / (1 - rho);
  return { mean, p95: Number.isFinite(mean) ? -Math.log(0.05) * mean : Infinity };
}

export function scenarioOf(arch: ResolvedArchitecture, name?: string): ResolvedScenario {
  return getScenario(arch, name);
}
