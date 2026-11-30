import { num, str } from "../catalog/common";
import { priceOf, SECONDS_PER_MONTH } from "../catalog/prices";
import type { AutoscaleConfig, HostResources, LatencyInfo, LogModel, WarehouseModel } from "../catalog/types";
import { availableCpu, availableMemory, backupEgress, cpuDemand, flowNetwork, memoryUse, overageMonthly, residentResources, serverSpec, type ServerSpec } from "../hosting/model";
import { count, createRng, deriveSeed, gammaMeanVar, normal, type Rng } from "../random";
import { getScenario } from "../spec/resolve";
import { parseSchedule, nextRun, type Schedule } from "../spec/schedule";
import type { ResolvedArchitecture, ResolvedComponent, ResolvedFlow, ResolvedIncident, ResolvedScenario, ResolvedSlo } from "../spec/types";
import { formatDuration, formatNumber, formatSimClock, formatTimeOfDay } from "../units";
import { microLatency, nodeCapacity, type NodeCapacity } from "./capacity";
import { Fifo, serve, type Cohort } from "./cohort";
import { isSplit, outputFactors, propagateRates } from "./flowrates";
import { buildTopology, busiestInstanceShare, keyInfo, upstreamPartitions } from "./graph";
import { Histogram } from "./histogram";
import { gammaCdfMoments, uniformMoments } from "./queueing";
import { activityMultiplier, effectiveTraffic, trafficMultiplier, trafficStats, type EffectiveTraffic } from "./traffic";
import type { BatchRunRecord, Health, NodeSeries, NodeSummary, SimEvent, SimResult, SloResult } from "./types";

export interface SimulateOptions {
  scenario?: string;
  seed?: number;
  /** No random noise, crashes or failures: a reproducible "expected" run. */
  deterministic?: boolean;
  maxSeriesPoints?: number;
  horizon?: number;
  tick?: number;
  /** Absolute source rates for replays/backtests: id → [[t, records/s], ...]. */
  sourceRates?: Record<string, Array<[number, number]>>;
  /** Skip time series (faster Monte Carlo runs). */
  noSeries?: boolean;
}

const NICE_TICKS = [0.5, 1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600];

export function autoTick(horizon: number): number {
  const target = horizon / 8640;
  for (const t of NICE_TICKS) if (t >= target - 1e-9) return t;
  return 600;
}

/** Longest batch/drop period in the architecture (seconds). */
export function longestPeriod(arch: ResolvedArchitecture): number {
  let longest = 0;
  for (const c of arch.components) {
    if (c.type.kind === "batch") {
      const sch = scheduleOf(c);
      if (sch) longest = Math.max(longest, sch.every);
    }
    const drop = c.type.model.source?.drop?.(c.params);
    if (drop) longest = Math.max(longest, drop.every);
  }
  return longest;
}

/** Extends the horizon to whole days covering ≥ 1 steady-state period of long schedules. */
export function effectiveHorizon(arch: ResolvedArchitecture, requested: number): number {
  const period = longestPeriod(arch);
  if (period >= 6 * 3600 && requested < period + 6 * 3600) {
    return Math.ceil((period + 6 * 3600) / 86400) * 86400;
  }
  return requested;
}

export function scheduleOf(c: ResolvedComponent): Schedule | undefined {
  const s = str(c.params, "schedule", "");
  if (s) return parseSchedule(s);
  const every = num(c.params, "syncEvery", 0);
  if (every > 0) return { every, offset: 0, label: `every ${formatDuration(every)}` };
  return undefined;
}

// ------------------------------------------------------------------ runtime types

interface Stats {
  totalIn: number;
  totalOut: number;
  peakUtil: number;
  sumUtil: number;
  nUtil: number;
  peakOffered: number;
  maxBacklog: number;
  maxLag: number;
  dropped: number;
  lostRetention: number;
  errorsRouted: number;
  errorsLost: number;
  timeouts: number;
  retryExhausted: number;
  saturatedSec: number;
  downSec: number;
  instMin: number;
  instMax: number;
  cost: number;
  limitedBy: string;
  health: Health;
  satRun: number;
  okRun: number;
  inSat: boolean;
  lossNotified: boolean;
  lastSatEvent: number;
  // sample-window accumulators
  wIn: number;
  wOut: number;
  wUtil: number;
  wUtilN: number;
  wBacklog: number;
  wLag: number;
  wInst: number;
  wCost: number;
  wHealth: Health;
}

function newStats(): Stats {
  return {
    totalIn: 0,
    totalOut: 0,
    peakUtil: 0,
    sumUtil: 0,
    nUtil: 0,
    peakOffered: 0,
    maxBacklog: 0,
    maxLag: 0,
    dropped: 0,
    lostRetention: 0,
    errorsRouted: 0,
    errorsLost: 0,
    timeouts: 0,
    retryExhausted: 0,
    saturatedSec: 0,
    downSec: 0,
    instMin: Infinity,
    instMax: 0,
    cost: 0,
    limitedBy: "",
    health: "idle",
    satRun: 0,
    okRun: 0,
    inSat: false,
    lossNotified: false,
    lastSatEvent: -Infinity,
    wIn: 0,
    wOut: 0,
    wUtil: 0,
    wUtilN: 0,
    wBacklog: 0,
    wLag: 0,
    wInst: 0,
    wCost: 0,
    wHealth: "idle",
  };
}

interface Base {
  c: ResolvedComponent;
  i: number;
  out: ResolvedFlow[];
  err: ResolvedFlow[];
  split: boolean;
  wsum: number;
  inbox: Cohort[];
  st: Stats;
  costFactor: number;
  series?: NodeSeries;
  lastBirth: number;
}

interface SourceRt extends Base {
  kind: "source";
  origin: number;
  rate: number;
  recordSize: number;
  mode: "push" | "pull" | "drop";
  traffic: EffectiveTraffic;
  noise: number;
  bufferSeconds: number;
  avgRate: number;
  buf: Fifo;
  hold: Fifo;
  busy: number;
  extraction: number;
  drop?: { every: number; at: number; records: number };
  nextDrop: number;
  produced: number;
  rng: Rng;
  replay?: Array<[number, number]>;
}

interface ServerRt extends Base {
  kind: "server" | "sink";
  fifo: Fifo;
  busyUntil: number;
  bufferSeconds: number;
  onFull: string;
  sel: number;
  size: number;
  errRate: number;
  instances: number;
  auto?: AutoscaleConfig;
  pending: Array<{ at: number; n: number }>;
  recs: Array<{ t: number; d: number }>;
  lastEval: number;
  pauseUntil: number;
  newInst: number;
  downUntil: number;
  replay: number;
  mtbf: number;
  restart: number;
  checkpoint: number;
  arrEma: number;
  avgSize: number;
  partitions?: number;
  key?: { source: string; keys: number; skew: number };
  cap: NodeCapacity;
  nominalMu: number;
  mu: number;
  timeout: number;
  retries: number;
  poisonSeen: number;
  retryQueue: Cohort[];
  rng: Rng;
  upstreamLog?: { log: LogRt; consumer: Consumer };
  /** Records/s served in the last tick. */
  servedRate: number;
}

interface Consumer {
  flow: ResolvedFlow;
  to: number;
  fifo: Fifo;
  busy: number;
  batch: boolean;
  readRecords: number;
  readBytes: number;
}

interface LogRt extends Base {
  kind: "log";
  lm: LogModel;
  consumers: Consumer[];
  retention: number;
  replication: number;
  stored: number;
  prefill: number;
  storedLog: Array<{ t: number; b: number }>;
  storedHead: number;
  writeEma: number;
  avgSize: number;
  ingestCap: number;
  readCap: number;
  produce: LatencyInfo;
}

interface Run {
  job: BatchRt;
  trigger: number;
  cohorts: Cohort[];
  records: number;
  bytes: number;
  work: number;
  overhead: number;
  scanned: number;
  remaining: number;
  attempt: number;
  maxAttempts: number;
  failAt: number;
  state: "slot" | "starting" | "queued" | "running" | "retry";
  readyAt: number;
  cursor: number;
  computeStart: number;
  slotWaitSince: number;
  queueWaitSince: number;
  rate: number;
  detFail?: string;
  holdsSlot: boolean;
  record: BatchRunRecord;
}

interface BatchRt extends Base {
  kind: "batch";
  pending: Fifo;
  schedule?: Schedule;
  nextTrigger: number;
  parents: number[];
  lastTrigger: number;
  lastSuccessEnd: number;
  logInputs: Array<{ log: LogRt; consumer: Consumer }>;
  pool?: WarehouseRt;
  orch?: OrchRt;
  active?: Run;
  retryDelay: number;
  retries: number;
  failureRate: number;
  sel: number;
  size: number;
  skipped: number;
  rng: Rng;
  completions: Array<{ trigger: number; end?: number; ok: boolean }>;
}

interface QueryLoad {
  sink: ServerRt;
  qps: number;
  scan: number;
  profile: string;
  hist: Histogram;
}

interface WarehouseRt extends Base {
  kind: "warehouse";
  wm: WarehouseModel;
  units: number;
  running: Run[];
  queue: Run[];
  lastActiveEnd: number;
  awake: boolean;
  awakeSince: number;
  awakeSec: number;
  maxQueued: number;
  throughput: number;
  hourly: number;
  perTiB: number;
  /** Fixed USD/hour (platform fee) billed whether or not the warehouse is awake. */
  fixedHourly: number;
  qShare: number;
  busyThisTick: boolean;
  queryLoads: QueryLoad[];
}

interface OrchRt extends Base {
  kind: "orchestrator";
  slots: number;
  used: number;
  waiting: Run[];
  startLatency: number;
  hourly: number;
}

interface HostRt extends Base {
  kind: "host";
  spec: ServerSpec;
  hourly: number;
  residents: number[];
  res: HostResources[];
  availCpu: number;
  availMem: number;
  downUntil: number;
  mtbf: number;
  restart: number;
  rng: Rng;
  /** Public outbound bytes over the horizon. */
  egress: number;
  backupRate: number;
  lastIn: number[];
  cpuPeak: number;
  minFactor: number;
  memPeak: number;
  diskPeak: number;
  oomKills: number;
  lastOom: number;
  diskFull: boolean;
}

type Rt = SourceRt | ServerRt | LogRt | BatchRt | WarehouseRt | OrchRt | HostRt;

interface Effect {
  cap: number;
  latencyScale: number;
  errorExtra: number;
  poison: boolean;
  paused: boolean;
  keyShare: number;
}

const ema = (prev: number, v: number, alpha: number) => prev + alpha * (v - prev);

// ------------------------------------------------------------------ simulate

export function simulate(arch: ResolvedArchitecture, opts: SimulateOptions = {}): SimResult {
  const startedAt = Date.now();
  const scenario: ResolvedScenario = getScenario(arch, opts.scenario);
  const topo = buildTopology(arch);
  const seed = opts.seed ?? scenario.seed;
  const det = !!opts.deterministic;
  const H = effectiveHorizon(arch, opts.horizon ?? scenario.horizon);
  const dt = opts.tick ?? (scenario.tick > 0 ? scenario.tick : autoTick(H));
  const ticks = Math.max(1, Math.ceil(H / dt - 1e-9));
  const prices = arch.settings.prices;
  const warnings: string[] = [];
  if (H > (opts.horizon ?? scenario.horizon)) {
    warnings.push(`Horizon extended to ${formatDuration(H)} to cover a full cycle of the longest batch schedule.`);
  }
  const events: SimEvent[] = [];
  const pushEvent = (e: SimEvent) => {
    if (events.length < 500) events.push(e);
  };

  const comps = arch.components;
  const N = comps.length;
  const idxOf = new Map(comps.map((c, i) => [c.id, i]));
  const sourceIds = comps.filter((c) => c.type.kind === "source").map((c) => c.id);
  const originOf = new Map(sourceIds.map((id, i) => [id, i]));

  // Steady-state average rates (initial state: warm caches, prefilled logs, warm autoscalers).
  const traffic = new Map<string, EffectiveTraffic>();
  for (const id of sourceIds) traffic.set(id, effectiveTraffic(arch.byId.get(id)!, scenario));
  const avgMult = new Map(sourceIds.map((id) => [id, trafficStats(traffic.get(id)!, H).avg]));
  const t0Mult = new Map(sourceIds.map((id) => [id, trafficMultiplier(traffic.get(id)!, 0, H)]));
  const baseRate = (c: ResolvedComponent) => c.type.model.source!.rate(c.params);
  const steady = propagateRates(arch, topo, (c) => baseRate(c) * (avgMult.get(c.id) ?? 1));
  const start = propagateRates(arch, topo, (c) => baseRate(c) * (t0Mult.get(c.id) ?? 1));

  // ---------------------------------------------------------------- build runtimes
  const rts: Rt[] = new Array(N);
  const outOf = (id: string) => topo.outFlows.get(id) ?? [];
  comps.forEach((c, i) => {
    const flows = outOf(c.id);
    const out = flows.filter((f) => f.port === "out");
    const err = flows.filter((f) => f.port === "errors");
    const base: Base = {
      c,
      i,
      out,
      err,
      split: isSplit(out),
      wsum: out.reduce((s, f) => s + f.weight, 0) || 1,
      inbox: [],
      st: newStats(),
      costFactor: num(c.params, "costFactor", 1),
      lastBirth: -Infinity,
    };
    const inRec = steady.inRecords.get(c.id) ?? 0;
    const inBytes = steady.inBytes.get(c.id) ?? 0;
    const avgSize = inRec > 0 ? inBytes / inRec : 1000;
    switch (c.type.kind) {
      case "source": {
        const sm = c.type.model.source!;
        const drop = sm.drop?.(c.params);
        rts[i] = {
          ...base,
          kind: "source",
          origin: originOf.get(c.id)!,
          rate: sm.rate(c.params),
          recordSize: sm.recordSize(c.params),
          mode: sm.mode(c.params),
          traffic: traffic.get(c.id)!,
          noise: 0,
          bufferSeconds: sm.bufferSeconds(c.params),
          avgRate: sm.rate(c.params) * (avgMult.get(c.id) ?? 1),
          buf: new Fifo(),
          hold: new Fifo(),
          busy: 0,
          extraction: sm.extraction?.(c.params) ?? Infinity,
          drop,
          nextDrop: drop ? nextRun({ every: drop.every, offset: drop.at % drop.every, label: "" }, 0) : Infinity,
          produced: 0,
          rng: createRng(deriveSeed(seed, `src:${c.id}`)),
          replay: opts.sourceRates?.[c.id],
        };
        break;
      }
      case "server":
      case "sink": {
        const f = outputFactors(c);
        const m = c.type.model;
        const auto = m.autoscale?.(c.params);
        const staticInst = m.instances?.(c.params) ?? 1;
        let instances = staticInst;
        if (auto) {
          if (auto.target >= 1) {
            // Functions start warm at the initial demand.
            const cap1 = nodeCapacity(c, { avgRecordSize: avgSize, instances: 1, prices: c.prices });
            const per = cap1.perInstance ?? cap1.recordsPerSec;
            instances = Math.min(auto.max, Math.max(1, Math.ceil(((start.inRecords.get(c.id) ?? 0) / Math.max(1e-9, per)) * 1.2)));
          } else instances = Math.min(auto.max, Math.max(auto.min, staticInst));
        }
        const up = upstreamPartitions(arch, topo, c.id);
        const cap = nodeCapacity(c, { avgRecordSize: avgSize, instances: auto ? instances : undefined, upstreamPartitions: c.type.partitionedConsumer ? up.partitions : undefined, prices: c.prices });
        rts[i] = {
          ...base,
          kind: c.type.kind,
          fifo: new Fifo(),
          busyUntil: 0,
          bufferSeconds: num(c.params, "buffer", 30),
          onFull: str(c.params, "onFull", "backpressure"),
          sel: f.selectivity,
          size: f.sizeFactor,
          errRate: f.errorRate,
          instances,
          auto,
          pending: [],
          recs: [],
          lastEval: -Infinity,
          pauseUntil: -Infinity,
          newInst: 0,
          downUntil: -Infinity,
          replay: 0,
          mtbf: num(c.params, "mtbf", 0),
          restart: num(c.params, "restartTime", 60),
          checkpoint: num(c.params, "checkpointInterval", 0),
          arrEma: start.inRecords.get(c.id) ?? 0,
          avgSize,
          partitions: c.type.partitionedConsumer ? up.partitions : undefined,
          key: keyInfo(arch, topo, c.id),
          cap,
          nominalMu: cap.recordsPerSec,
          mu: cap.recordsPerSec,
          timeout: num(c.params, "timeout", 0),
          retries: num(c.params, "retries", 0),
          poisonSeen: 0,
          servedRate: 0,
          retryQueue: [],
          rng: createRng(deriveSeed(seed, `srv:${c.id}`)),
        };
        break;
      }
      case "log": {
        const lm = c.type.model.log!;
        const retention = lm.retention(c.params);
        const replication = lm.replication(c.params);
        const initial = lm.initialBytes?.(c.params) ?? 0;
        // Steady state of a typical month: retained data (capped at half a month of accumulation).
        const prefill = inBytes * Math.min(retention, SECONDS_PER_MONTH / 2) * replication;
        rts[i] = {
          ...base,
          kind: "log",
          lm,
          consumers: [],
          retention,
          replication,
          stored: initial,
          prefill,
          storedLog: [],
          storedHead: 0,
          writeEma: inBytes,
          avgSize,
          ingestCap: lm.ingest(c.params, { avgRecordSize: avgSize, prices: c.prices }).recordsPerSec,
          readCap: 0,
          produce: lm.produceLatency(c.params),
        };
        break;
      }
      case "batch": {
        const f = outputFactors(c);
        rts[i] = {
          ...base,
          kind: "batch",
          pending: new Fifo(),
          schedule: scheduleOf(c),
          nextTrigger: Infinity,
          parents: [],
          lastTrigger: -Infinity,
          lastSuccessEnd: -Infinity,
          logInputs: [],
          retryDelay: num(c.params, "retryDelay", 300),
          retries: Math.max(0, Math.round(num(c.params, "retries", 0))),
          failureRate: num(c.params, "failureRate", 0),
          sel: f.selectivity,
          size: f.sizeFactor,
          skipped: 0,
          rng: createRng(deriveSeed(seed, `batch:${c.id}`)),
          completions: [],
        };
        break;
      }
      case "pool": {
        const m = c.type.model;
        if (m.host) {
          const spec = serverSpec(c);
          rts[i] = {
            ...base,
            kind: "host",
            spec,
            hourly: m.poolHourly?.(c.params, c.prices) ?? 0,
            residents: [],
            res: [],
            availCpu: availableCpu(spec),
            availMem: availableMemory(spec),
            downUntil: -Infinity,
            mtbf: num(c.params, "mtbf", 0),
            restart: num(c.params, "restartTime", 900),
            rng: createRng(deriveSeed(seed, `host:${c.id}`)),
            egress: 0,
            backupRate: 0,
            lastIn: [],
            cpuPeak: 0,
            minFactor: 1,
            memPeak: 0,
            diskPeak: 0,
            oomKills: 0,
            lastOom: -Infinity,
            diskFull: false,
          };
          break;
        }
        if (m.warehouse) {
          const wm = m.warehouse;
          rts[i] = {
            ...base,
            kind: "warehouse",
            wm,
            units: wm.minUnits(c.params),
            running: [],
            queue: [],
            lastActiveEnd: -Infinity,
            awake: false,
            awakeSince: 0,
            awakeSec: 0,
            maxQueued: 0,
            throughput: wm.clusterThroughput(c.params),
            hourly: wm.clusterHourly(c.params, c.prices),
            perTiB: wm.perTiBScanned(c.params, c.prices),
            fixedHourly: m.poolHourly?.(c.params, c.prices) ?? 0,
            qShare: 0,
            busyThisTick: false,
            queryLoads: [],
          };
        } else {
          const om = m.orchestrator;
          rts[i] = {
            ...base,
            kind: "orchestrator",
            slots: om?.slots(c.params) ?? 16,
            used: 0,
            waiting: [],
            startLatency: om?.startLatency(c.params) ?? 10,
            hourly: m.poolHourly?.(c.params, c.prices) ?? 0,
          };
        }
        break;
      }
    }
  });

  // Wire logs → consumers, batch inputs, pools, orchestrators, query loads.
  for (const rt of rts) {
    if (rt.kind === "log") {
      for (const f of outOf(rt.c.id)) {
        const to = idxOf.get(f.to)!;
        const cons: Consumer = { flow: f, to, fifo: new Fifo(), busy: 0, batch: rts[to].kind === "batch", readRecords: 0, readBytes: 0 };
        rt.consumers.push(cons);
        const target = rts[to];
        if (target.kind === "batch") target.logInputs.push({ log: rt, consumer: cons });
        if (target.kind === "server" || target.kind === "sink") target.upstreamLog = { log: rt, consumer: cons };
      }
      rt.readCap = rt.lm.readPerConsumer(rt.c.params, { avgRecordSize: rt.avgSize, consumers: Math.max(1, rt.consumers.length), prices: rt.c.prices });
    }
  }
  for (const rt of rts) {
    if (rt.kind === "batch") {
      const poolParam = rt.c.type.model.batch?.poolParam;
      const poolId = poolParam ? str(rt.c.params, poolParam, "") : "";
      if (poolId) rt.pool = rts[idxOf.get(poolId)!] as WarehouseRt;
      const orchId = str(rt.c.params, "orchestrator", "");
      if (orchId) rt.orch = rts[idxOf.get(orchId)!] as OrchRt;
      rt.parents = nearestBatchParents(rt.c.id).map((id) => idxOf.get(id)!);
      if (rt.schedule) rt.nextTrigger = nextRun(rt.schedule, 0);
      else if (rt.parents.length === 0) {
        rt.schedule = { every: 86400, offset: 0, label: "@daily (default)" };
        rt.nextTrigger = 0;
        warnings.push(`${rt.c.id}: no schedule and no upstream batch job; assuming @daily.`);
      }
    }
    if (rt.kind === "sink" || rt.kind === "server") {
      const q = rt.c.type.model.queries;
      if (q) {
        const whId = str(rt.c.params, q.poolParam, "");
        if (whId) {
          const wh = rts[idxOf.get(whId)!] as WarehouseRt;
          wh.queryLoads.push({ sink: rt, qps: q.queriesPerSec(rt.c.params), scan: q.scanBytes(rt.c.params), profile: q.profile(rt.c.params), hist: new Histogram() });
        }
      }
    }
  }

  // Servers: residents, public flows (billed against the traffic quota) and backup uploads.
  const hosts = rts.filter((r): r is HostRt => r.kind === "host");
  const hostOf = new Map(hosts.map((h) => [h.c.id, h]));
  for (const h of hosts) {
    comps.forEach((c, i) => {
      if (c.host !== h.c.id) return;
      h.residents.push(i);
      h.res.push(residentResources(c));
      h.lastIn.push(0);
    });
  }
  const publicFlowHost = new Map<string, HostRt>();
  for (const f of arch.flows) if (flowNetwork(arch, f) === "public") publicFlowHost.set(f.id, hostOf.get(arch.byId.get(f.from)!.host!)!);
  for (const b of backupEgress(arch)) if (b.network === "public" && b.from && hostOf.has(b.from)) hostOf.get(b.from)!.backupRate += b.bytesPerSec;
  const oomUntil = new Float64Array(N).fill(-Infinity);
  const cpuShareOf = new Float64Array(N).fill(1);

  /** How much of its CPU a component wants this tick (independent of contention, so the share is stable). */
  function wantOf(rt: Rt): number {
    switch (rt.kind) {
      case "server":
      case "sink": {
        // Work it would do without contention: what it served (scaled back up by last tick's CPU share), or
        // what arrives. A service blocked by a dead downstream serves nothing and burns no CPU.
        if (rt.nominalMu <= 0) return 0;
        return Math.min(1, Math.max(rt.arrEma, rt.servedRate / Math.max(0.05, cpuShareOf[rt.i])) / rt.nominalMu);
      }
      case "log":
        return rt.ingestCap > 0 ? Math.min(1, rt.writeEma / Math.max(1, rt.avgSize) / rt.ingestCap) : 0;
      case "batch":
        return rt.active ? 1 : 0;
      case "warehouse":
        return rt.running.length > 0 ? 1 : 0.05;
      case "orchestrator":
        return rt.used / Math.max(1, rt.slots);
      default:
        return 0;
    }
  }

  function stepHosts(t: number, T: number) {
    const tickDt = T - t;
    for (const h of hosts) {
      const he = effects[h.i];
      if (!det && h.mtbf > 0 && t >= h.downUntil && h.rng() < tickDt / h.mtbf) {
        h.downUntil = t + h.restart;
        pushEvent({ t, component: h.c.id, kind: "crash", severity: "critical", message: `${h.c.label}: server failed, ${h.residents.length} component(s) down for ${formatDuration(h.restart)}` });
      }
      const down = t < h.downUntil || he.cap <= 0;
      let demand = 0;
      let mem = 0;
      let disk = 0;
      h.residents.forEach((ri, k) => {
        const rt = rts[ri];
        const res = h.res[k];
        const w = oomUntil[ri] > t ? 0 : wantOf(rt);
        demand += cpuDemand(rt.c, res, w);
        mem += oomUntil[ri] > t ? 0 : memoryUse(rt.c, res, w);
        if (rt.kind === "log") disk += (rt.stored + (rt.retention <= SECONDS_PER_MONTH / 2 ? rt.prefill * Math.max(0, 1 - t / rt.retention) : rt.prefill)) / 1e9;
        else if (rt.kind === "server" || rt.kind === "sink") disk += res.diskGb + ((rt.c.profile?.diskGrowth ?? 0) * rt.st.totalIn * rt.avgSize) / 1e9;
        else disk += res.diskGb;
      });
      const factor = demand > h.availCpu ? h.availCpu / demand : 1;
      // Out of memory: the kernel kills the largest container; it restarts after its restart time.
      if (!down && mem > h.availMem && t - h.lastOom >= 60) {
        let victim = -1;
        let biggest = 0;
        h.residents.forEach((ri, k) => {
          if (oomUntil[ri] > t) return;
          if (h.res[k].memGb > biggest) {
            biggest = h.res[k].memGb;
            victim = ri;
          }
        });
        if (victim >= 0) {
          const v = rts[victim];
          const restart = v.kind === "server" || v.kind === "sink" ? v.restart : 60;
          oomUntil[victim] = t + restart;
          h.lastOom = t;
          h.oomKills++;
          if (v.kind === "server" && v.checkpoint > 0) v.replay += (v.checkpoint / 2) * v.arrEma;
          pushEvent({ t, component: v.c.id, kind: "crash", severity: "critical", message: `${v.c.label}: OOM-killed on ${h.c.label} (${mem.toFixed(1)} of ${h.availMem.toFixed(1)} GB in use), restarting in ${formatDuration(restart)}` });
        }
      }
      if (disk > h.spec.diskGb && !h.diskFull) {
        h.diskFull = true;
        pushEvent({ t, component: h.c.id, kind: "saturated", severity: "critical", message: `${h.c.label}: disk full (${disk.toFixed(0)} of ${h.spec.diskGb} GB); databases and logs stop accepting writes` });
      } else if (h.diskFull && disk < h.spec.diskGb * 0.95) h.diskFull = false;
      for (const ri of h.residents) {
        const e = effects[ri];
        const rt = rts[ri];
        if (down || oomUntil[ri] > t) {
          e.cap = 0;
          continue;
        }
        if (h.diskFull && (rt.c.type.stateful || rt.kind === "log")) e.cap = 0;
        cpuShareOf[ri] = factor;
        e.cap *= factor * Math.min(1, he.cap);
        e.latencyScale *= he.latencyScale / Math.max(0.05, factor);
      }
      const ratio = demand / Math.max(1e-9, h.availCpu);
      h.cpuPeak = Math.max(h.cpuPeak, ratio);
      h.minFactor = Math.min(h.minFactor, factor);
      h.memPeak = Math.max(h.memPeak, mem);
      h.diskPeak = Math.max(h.diskPeak, disk);
      trackUtil(h, Math.min(1, ratio), ratio);
      h.st.wInst = h.residents.length;
      if (down) h.st.downSec += tickDt;
      h.st.limitedBy = factor < 1 ? `CPU contention (${formatNumber(demand)} of ${formatNumber(h.availCpu)} vCPU wanted)` : mem > h.availMem ? "memory" : "";
      setHealth(h, down ? "failed" : factor < 0.9 || h.diskFull || mem > h.availMem ? "saturated" : factor < 1 || mem > h.availMem * 0.9 || disk > h.spec.diskGb * 0.85 ? "warning" : h.residents.length ? "healthy" : "idle", T, tickDt);
      addCost(h, h.hourly * (tickDt / 3600));
      // Outbound traffic: responses sent by residents (requests received this tick) and backup uploads.
      h.residents.forEach((ri, k) => {
        const rt = rts[ri];
        const got = rt.st.totalIn - h.lastIn[k];
        h.lastIn[k] = rt.st.totalIn;
        if (got > 0 && rt.c.type.model.responseBytes) h.egress += rt.c.type.model.responseBytes(rt.c.params, got);
      });
      h.egress += h.backupRate * tickDt;
    }
  }

  function nearestBatchParents(id: string): string[] {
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

  // ---------------------------------------------------------------- SLO plumbing
  const latencySlos = arch.slos.filter((s) => s.type === "latency");
  const sloHists = new Map<string, Histogram>(latencySlos.map((s) => [s.name, new Histogram()]));
  const sloWindow = new Map<string, Histogram>(latencySlos.map((s) => [s.name, new Histogram()]));
  const sloAt = new Map<number, Array<{ slo: ResolvedSlo; origin: number }>>();
  for (const s of latencySlos) {
    const i = idxOf.get(s.to!)!;
    const list = sloAt.get(i) ?? [];
    list.push({ slo: s, origin: originOf.get(s.from!) ?? -1 });
    sloAt.set(i, list);
  }
  const freshnessSlos = arch.slos.filter((s) => s.type === "freshness");
  const freshMax = new Map<string, number>(freshnessSlos.map((s) => [s.name, 0]));
  const sampleRng = createRng(deriveSeed(seed, "latency-samples"));

  function recordLatency(i: number, c: Cohort) {
    const list = sloAt.get(i);
    if (!list) return;
    for (const { slo, origin } of list) {
      if (c.origin !== origin) continue;
      const h = sloHists.get(slo.name)!;
      const w = sloWindow.get(slo.name)!;
      const K = 4;
      for (let k = 0; k < K; k++) {
        const f = (k + 0.5) / K;
        const exit = c.a + f * c.s;
        const born = c.b0 + f * (c.b1 - c.b0);
        // Latency distributions are always sampled (seeded): "deterministic" only removes traffic noise and failures.
        const micro = gammaMeanVar(sampleRng, c.mm, c.mv);
        const lat = Math.max(0, exit - born) + micro;
        h.add(lat, c.n / K);
        w.add(lat, c.n / K);
      }
    }
  }

  // ---------------------------------------------------------------- loss accounting
  const loss = { total: 0, producerBuffer: 0, overflow: 0, retention: 0, unroutedErrors: 0, retryExhausted: 0, byComponent: {} as Record<string, number> };
  const addLoss = (rt: Base, cause: "producerBuffer" | "overflow" | "retention" | "unroutedErrors" | "retryExhausted", n: number, t: number) => {
    if (!(n > 1e-9)) return;
    loss.total += n;
    loss[cause] += n;
    loss.byComponent[rt.c.id] = (loss.byComponent[rt.c.id] ?? 0) + n;
    if (!rt.st.lossNotified) {
      rt.st.lossNotified = true;
      const why: Record<string, string> = {
        producerBuffer: "producer buffer overflowed",
        overflow: "buffer full, dropping records",
        retention: "unread data expired (retention exceeded)",
        unroutedErrors: "failed records dropped (no errors/DLQ route)",
        retryExhausted: "requests failed after exhausting retries",
      };
      pushEvent({ t, component: rt.c.id, kind: cause === "retention" ? "retention_loss" : "data_loss", severity: "critical", message: `${rt.c.label}: data loss started, ${why[cause]}` });
    }
  };
  let produced = 0;
  let delivered = 0;

  // ---------------------------------------------------------------- effects (incidents)
  const effects: Effect[] = Array.from({ length: N }, () => ({ cap: 1, latencyScale: 1, errorExtra: 0, poison: false, paused: false, keyShare: 0 }));
  const incidentState = scenario.incidents.map(() => ({ started: false, ended: false }));
  function computeEffects(t: number) {
    for (const e of effects) {
      e.cap = 1;
      e.latencyScale = 1;
      e.errorExtra = 0;
      e.poison = false;
      e.paused = false;
      e.keyShare = 0;
    }
    scenario.incidents.forEach((inc: ResolvedIncident, k) => {
      const active = t >= inc.at && t < inc.at + inc.duration;
      const s = incidentState[k];
      if (active && !s.started) {
        s.started = true;
        pushEvent({ t: inc.at, component: inc.target, kind: "incident_start", severity: "warning", message: incidentLabel(inc) });
      }
      if (!active && s.started && !s.ended && t >= inc.at + inc.duration) {
        s.ended = true;
        pushEvent({ t: inc.at + inc.duration, component: inc.target, kind: "incident_end", severity: "info", message: `${incidentLabel(inc)} ended` });
      }
      if (!active) return;
      if (inc.type === "az_outage") {
        comps.forEach((c, i) => {
          if (c.az === inc.az) effects[i].cap = 0;
          else if (!c.az && c.azs > 1) effects[i].cap *= 1 - 1 / c.azs;
        });
        return;
      }
      const i = idxOf.get(inc.target!)!;
      const e = effects[i];
      switch (inc.type) {
        case "outage":
          e.cap = 0;
          break;
        case "degradation":
          e.cap *= inc.factor;
          e.latencyScale *= 1 / Math.max(0.05, inc.factor);
          break;
        case "capacity_cut":
        case "rate_limit_cut":
          e.cap *= inc.factor;
          break;
        case "upstream_delay":
          e.paused = true;
          break;
        case "poison_messages":
          e.errorExtra += inc.fraction;
          e.poison = true;
          break;
        case "schema_drift":
          e.errorExtra += inc.fraction;
          break;
        case "hot_key":
          e.keyShare = Math.max(e.keyShare, inc.keyShare);
          break;
      }
    });
  }

  // ---------------------------------------------------------------- series
  const maxPoints = opts.noSeries ? 0 : (opts.maxSeriesPoints ?? 480);
  const sampleEvery = maxPoints > 0 ? Math.max(1, Math.ceil(ticks / maxPoints)) : Infinity;
  const seriesT: number[] = [];
  const seriesCost: number[] = [];
  const seriesSlo: Record<string, number[]> = Object.fromEntries(latencySlos.map((s) => [s.name, [] as number[]]));
  const seriesFresh: Record<string, number[]> = Object.fromEntries(freshnessSlos.map((s) => [s.name, [] as number[]]));
  if (maxPoints > 0) {
    for (const rt of rts) rt.series = { inRate: [], outRate: [], backlog: [], lag: [], utilization: [], instances: [], costRate: [], health: [] };
  }
  let windowTicks = 0;
  let windowCost = 0;

  // ---------------------------------------------------------------- helpers
  const order = topo.order.map((id) => idxOf.get(id)!);
  const accept = new Float64Array(N);

  function downstreamLimit(rt: Base & { sel?: number; errRate?: number }): number {
    if (rt.out.length === 0) return Infinity;
    const factor = Math.max(1e-12, (rt.sel ?? 1) * (1 - (rt.errRate ?? 0)));
    let lim = Infinity;
    for (const f of rt.out) {
      const share = rt.split ? f.weight / rt.wsum : 1;
      const denom = factor * share * f.fraction;
      if (denom <= 1e-15) continue;
      lim = Math.min(lim, accept[idxOf.get(f.to)!] / denom);
    }
    return Math.max(0, lim);
  }

  function deliver(from: Base, f: ResolvedFlow, c: Cohort) {
    const to = idxOf.get(f.to)!;
    if (f.latency > 0) c.mm += f.latency;
    if (f.crossAz || f.crossRegion) {
      const key = f.crossRegion ? "aws.transfer.inter_region.gb" : "aws.transfer.inter_az.gb";
      from.st.cost += (c.bytes / 1e9) * priceOf(key, prices) * from.costFactor;
    }
    const egressHost = publicFlowHost.get(f.id);
    if (egressHost) egressHost.egress += c.bytes;
    accept[to] -= c.n;
    rts[to].inbox.push(c);
  }

  function routeOut(rt: Base & { sel?: number; size?: number }, piece: Cohort, okFraction: number) {
    const sel = rt.sel ?? 1;
    const size = rt.size ?? 1;
    const n = piece.n * okFraction * sel;
    if (n <= 0) return;
    rt.st.totalOut += n;
    rt.st.wOut += n;
    if (rt.out.length === 0) {
      delivered += n;
      return;
    }
    for (const f of rt.out) {
      const share = rt.split ? f.weight / rt.wsum : 1;
      const k = n * share * f.fraction;
      if (k <= 1e-12) continue;
      deliver(rt, f, { ...piece, n: k, bytes: (piece.bytes / Math.max(1e-12, piece.n)) * k * size });
    }
  }

  function routeErrors(rt: Base, piece: Cohort, frac: number, t: number) {
    const n = piece.n * frac;
    if (n <= 1e-12) return;
    if (rt.err.length === 0) {
      rt.st.errorsLost += n;
      addLoss(rt, "unroutedErrors", n, t);
      return;
    }
    rt.st.errorsRouted += n;
    for (const f of rt.err) deliver(rt, f, { ...piece, n: n * f.fraction, bytes: (piece.bytes / Math.max(1e-12, piece.n)) * n * f.fraction });
  }

  // ---------------------------------------------------------------- per-kind steps
  function rateAt(rt: SourceRt, t: number): number {
    if (rt.replay && rt.replay.length) {
      const s = rt.replay;
      if (t <= s[0][0]) return s[0][1];
      for (let k = 1; k < s.length; k++) {
        if (t <= s[k][0]) {
          const [t0, v0] = s[k - 1];
          const [t1, v1] = s[k];
          return v0 + ((v1 - v0) * (t - t0)) / Math.max(1e-9, t1 - t0);
        }
      }
      return s[s.length - 1][1];
    }
    return rt.rate * trafficMultiplier(rt.traffic, t, H);
  }

  function stepSource(rt: SourceRt, t: number, T: number) {
    const e = effects[rt.i];
    const tickDt = T - t;
    if (rt.mode === "drop" && rt.drop) {
      while (rt.nextDrop < T) {
        if (rt.nextDrop >= t - 1e-9) {
          const mult = trafficMultiplier(rt.traffic, rt.nextDrop, H);
          const n = rt.drop.records * (rt.traffic.profile === "constant" ? rt.traffic.multiplier : mult);
          const c: Cohort = { origin: rt.origin, n, bytes: n * rt.recordSize, a: rt.nextDrop, s: 0, b0: rt.nextDrop - rt.drop.every, b1: rt.nextDrop, mm: 0, mv: 0, attempt: 0, durable: true };
          produced += n;
          rt.produced += n;
          (e.paused ? rt.hold : rt.buf).push(c);
        }
        rt.nextDrop += rt.drop.every;
      }
    } else {
      let mult = 1;
      if (!det && rt.traffic.burstiness > 0) {
        const phi = Math.exp(-tickDt / 60);
        const sigma = rt.traffic.burstiness;
        rt.noise = phi * rt.noise + Math.sqrt(1 - phi * phi) * sigma * normal(rt.rng);
        mult = Math.exp(rt.noise - (sigma * sigma) / 2);
      }
      const mean = rateAt(rt, t + tickDt / 2) * mult * tickDt;
      const n = det ? mean : count(rt.rng, mean, 1);
      if (n > 0) {
        produced += n;
        rt.produced += n;
        const c: Cohort = { origin: rt.origin, n, bytes: n * rt.recordSize, a: t, s: tickDt, b0: t, b1: T, mm: 0, mv: 0, attempt: 0, durable: false };
        (e.paused ? rt.hold : rt.buf).push(c);
      }
    }
    if (!e.paused && rt.hold.length > 0) for (const c of rt.hold.drain()) rt.buf.pushOrdered({ ...c, a: Math.max(c.a, t), s: c.s });
    const limit = downstreamLimit(rt);
    const mu = Number.isFinite(rt.extraction) ? rt.extraction * e.cap : 1e15;
    const res = serve(rt.buf, mu, limit, t, T, rt.busy, (piece) => routeOut(rt, piece, 1));
    rt.busy = res.busyUntil;
    rt.st.totalIn += res.served;
    rt.st.wIn += res.served;
    const cap = rt.bufferSeconds * Math.max(rt.avgRate, rateAt(rt, t));
    if (rt.buf.records > cap) {
      const d = rt.buf.dropOldest(rt.buf.records - cap);
      rt.st.dropped += d.records;
      addLoss(rt, "producerBuffer", d.records, t);
    }
    const backlog = rt.buf.records + rt.hold.records;
    rt.st.maxBacklog = Math.max(rt.st.maxBacklog, backlog);
    const lag = backlog > 0 ? T - (rt.buf.oldestArrival() ?? rt.hold.oldestArrival() ?? T) : 0;
    rt.st.maxLag = Math.max(rt.st.maxLag, lag);
    rt.st.wBacklog = Math.max(rt.st.wBacklog, backlog);
    rt.st.wLag = Math.max(rt.st.wLag, lag);
    setHealth(rt, e.paused ? "warning" : backlog > 0 && lag > 30 ? "saturated" : "healthy", T, tickDt);
  }

  function updateAutoscale(rt: ServerRt, t: number) {
    const a = rt.auto!;
    for (let k = rt.pending.length - 1; k >= 0; k--) {
      const p = rt.pending[k];
      if (p.at <= t) {
        rt.instances = Math.min(a.max, rt.instances + p.n);
        rt.newInst += p.n;
        if (a.rescalePause > 0) rt.pauseUntil = t + a.rescalePause;
        rt.pending.splice(k, 1);
      }
    }
    if (t - rt.lastEval < a.interval) return;
    rt.lastEval = t;
    const per = Math.max(1e-9, rt.nominalMu / Math.max(1, rt.instances));
    const upstreamLag = rt.upstreamLog ? rt.upstreamLog.consumer.fifo.records : 0;
    const demand = rt.arrEma + (rt.fifo.records + upstreamLag) / 120;
    const target = a.target >= 1 ? 1 : a.target;
    let desired = Math.ceil(demand / (per * target) - 1e-9);
    desired = Math.min(a.max, Math.max(a.min, desired));
    rt.recs.push({ t, d: desired });
    while (rt.recs.length && rt.recs[0].t < t - a.scaleDownDelay) rt.recs.shift();
    const inFlight = rt.instances + rt.pending.reduce((s, p) => s + p.n, 0);
    if (desired > inFlight) {
      const step = Math.max(a.maxStepUp, a.target < 1 ? rt.instances : 0);
      const add = Math.min(desired - inFlight, step);
      rt.pending.push({ at: t + a.readyDelay, n: add });
      if (add >= Math.max(2, rt.instances * 0.25)) {
        pushEvent({ t, component: rt.c.id, kind: "scaled", severity: "info", message: `${rt.c.label}: scaling up ${Math.round(rt.instances)} → ${Math.round(inFlight + add)} (ready in ${formatDuration(a.readyDelay)})` });
      }
    } else if (rt.pending.length === 0) {
      const recent = rt.recs.reduce((m, r) => Math.max(m, r.d), 0);
      if (recent < rt.instances) {
        rt.instances = Math.max(a.min, recent);
        if (a.rescalePause > 0) rt.pauseUntil = t + a.rescalePause;
      }
    }
  }

  function computeServerCapacity(rt: ServerRt, t: number) {
    const e = effects[rt.i];
    const keyShare = rt.key ? effects[idxOf.get(rt.key.source)!].keyShare : 0;
    const inst = rt.auto ? rt.instances : (rt.c.type.model.instances?.(rt.c.params) ?? 1);
    const effInst = rt.partitions ? Math.min(inst, rt.partitions * Math.max(1, num(rt.c.params, "parallelizationFactor", 1))) : inst;
    const hot = busiestInstanceShare(rt.c, effInst, rt.partitions, rt.key, keyShare);
    rt.cap = nodeCapacity(rt.c, {
      avgRecordSize: rt.avgSize,
      upstreamPartitions: rt.partitions,
      hotShare: hot,
      instances: rt.auto ? rt.instances : undefined,
      arrivalRate: rt.arrEma,
      prices: rt.c.prices,
    });
    rt.nominalMu = rt.cap.recordsPerSec;
    let mu = rt.nominalMu * e.cap;
    if (t < rt.downUntil || t < rt.pauseUntil) mu = 0;
    if (e.poison && rt.err.length === 0 && rt.poisonSeen > 0) {
      const units = rt.partitions ?? Math.max(1, rt.cap.servers);
      mu *= Math.max(0, 1 - Math.min(1, rt.poisonSeen / units));
    }
    rt.mu = mu;
    rt.st.limitedBy = rt.cap.limitedBy ?? "";
  }

  function stepServer(rt: ServerRt, t: number, T: number) {
    const e = effects[rt.i];
    const tickDt = T - t;
    let arrivals = 0;
    if (rt.retryQueue.length) {
      for (const c of rt.retryQueue) {
        rt.fifo.push(c);
        arrivals += c.n;
      }
      rt.retryQueue.length = 0;
    }
    if (rt.inbox.length) {
      if (rt.inbox.length > 1) rt.inbox.sort((x, y) => x.a - y.a);
      let bytes = 0;
      let recs = 0;
      for (const c of rt.inbox) {
        rt.fifo.push(c);
        recs += c.n;
        bytes += c.bytes;
      }
      if (recs > 0) rt.avgSize = ema(rt.avgSize, bytes / recs, 0.2);
      arrivals += recs;
      rt.st.totalIn += recs;
      rt.st.wIn += recs;
      rt.inbox.length = 0;
    }
    rt.arrEma = ema(rt.arrEma, arrivals / tickDt, Math.min(1, tickDt / 30));
    const carried = rt.fifo.records - arrivals;
    const backlogged = carried > rt.mu * 0.5;
    const micro = microLatency(rt.cap, backlogged ? 0 : arrivals / tickDt, 1, e.latencyScale);
    let mMean = micro.mean;
    let mVar = micro.variance;
    if (rt.auto && rt.auto.coldStart > 0 && rt.newInst > 0) {
      const jobs = Math.max(1, arrivals / rt.cap.jobSize);
      const frac = Math.min(1, rt.newInst / jobs);
      mMean += frac * rt.auto.coldStart;
      mVar += frac * (1 - frac) * rt.auto.coldStart ** 2;
    }
    rt.newInst = 0;
    const limit = downstreamLimit(rt);
    let startAt = Math.max(rt.busyUntil, t);
    if (rt.replay > 0 && rt.mu > 0) {
      const used = Math.min(rt.replay, rt.mu * tickDt);
      rt.replay -= used;
      startAt = Math.max(startAt, t + used / rt.mu);
    }
    const eFrac = Math.min(1, rt.errRate + e.errorExtra);
    const backlogDelay = rt.mu > 0 ? carried / rt.mu : Infinity;
    const res = serve(rt.fifo, rt.mu, limit, t, T, startAt, (piece) => {
      piece.mm += mMean;
      piece.mv += mVar;
      let p = piece;
      if (rt.timeout > 0) {
        const pTimeout = 1 - gammaCdfMoments(Math.max(0, rt.timeout - backlogDelay), Math.max(1e-9, mMean), mVar);
        if (pTimeout > 1e-6) {
          const timedOut = p.n * pTimeout;
          rt.st.timeouts += timedOut;
          if (p.attempt < rt.retries) {
            rt.retryQueue.push({ ...p, n: timedOut, bytes: (p.bytes / Math.max(1e-12, p.n)) * timedOut, a: T, s: tickDt, mm: 0, mv: 0, attempt: p.attempt + 1 });
          } else {
            rt.st.retryExhausted += timedOut;
            addLoss(rt, "retryExhausted", timedOut, t);
          }
          p = { ...p, n: p.n - timedOut, bytes: p.bytes * (1 - pTimeout) };
        }
      }
      if (eFrac > 0) {
        if (e.poison && rt.err.length === 0) rt.poisonSeen += p.n * e.errorExtra;
        routeErrors(rt, p, eFrac, t);
      }
      const ok = { ...p, n: p.n * (1 - eFrac), bytes: p.bytes * (1 - eFrac) };
      recordLatency(rt.i, ok);
      if (ok.n > 0) rt.lastBirth = Math.max(rt.lastBirth, ok.b1);
      routeOut(rt, p, 1 - eFrac);
    });
    rt.busyUntil = res.busyUntil;
    rt.servedRate = res.served / tickDt;
    if (rt.retryQueue.length && rt.st.timeouts > 0 && !rt.st.inSat) {
      const retried = rt.retryQueue.reduce((s, c) => s + c.n, 0);
      if (retried > arrivals * 0.2 && arrivals > 0) {
        pushEvent({ t, component: rt.c.id, kind: "retry_storm", severity: "critical", message: `${rt.c.label}: ${formatNumber((retried / Math.max(1, arrivals)) * 100, 0)}% of traffic is retries after timeouts (retry storm)` });
      }
    }
    // Overflow handling.
    const capRecords = rt.bufferSeconds * Math.max(rt.nominalMu, 1e-9);
    if (rt.fifo.records > capRecords) {
      if (rt.onFull === "drop") {
        const d = rt.fifo.dropOldest(rt.fifo.records - capRecords);
        rt.st.dropped += d.records;
        addLoss(rt, "overflow", d.records, t);
      }
    }
    const util = rt.mu > 0 ? Math.min(1, res.served / (rt.mu * tickDt)) : rt.fifo.records > 0 ? 1 : 0;
    const offered = rt.nominalMu > 0 ? arrivals / tickDt / rt.nominalMu : 0;
    trackUtil(rt, util, offered);
    // Consumer lag belongs to the consumer: include what waits for it in the upstream log.
    const upFifo = rt.upstreamLog?.consumer.fifo;
    const backlog = rt.fifo.records + (upFifo?.records ?? 0);
    const oldest = Math.min(upFifo?.oldestArrival() ?? Infinity, rt.fifo.oldestArrival() ?? Infinity);
    const lag = backlog > 0 && Number.isFinite(oldest) ? T - oldest : 0;
    rt.st.maxBacklog = Math.max(rt.st.maxBacklog, backlog);
    rt.st.maxLag = Math.max(rt.st.maxLag, lag);
    rt.st.wBacklog = Math.max(rt.st.wBacklog, backlog);
    rt.st.wLag = Math.max(rt.st.wLag, lag);
    const inst = rt.auto ? rt.instances : (rt.c.type.model.instances?.(rt.c.params) ?? 1);
    rt.st.instMin = Math.min(rt.st.instMin, inst);
    rt.st.instMax = Math.max(rt.st.instMax, inst);
    rt.st.wInst = inst;
    const down = rt.mu <= 0 && (t < rt.downUntil || e.cap <= 0);
    if (down) rt.st.downSec += tickDt;
    let h: Health = "healthy";
    if (down) h = "failed";
    else if ((offered >= 1 && backlog > rt.mu * 5) || lag > 60) h = "saturated";
    else if (offered >= arch.settings.headroom || lag > 10) h = "warning";
    else if (arrivals === 0 && backlog === 0) h = "idle";
    setHealth(rt, h, T, tickDt);
    // Costs.
    const m = rt.c.type.model;
    const billedInst = inst + rt.pending.reduce((s, p) => s + p.n, 0);
    let cost = (m.hourly?.(rt.c.params, { instances: billedInst, prices: rt.c.prices }) ?? 0) * (tickDt / 3600);
    cost += m.usage?.(rt.c.params, { records: res.served, bytes: res.bytes, dt: tickDt, jobs: res.served / rt.cap.jobSize, busyServers: util * rt.cap.servers, prices: rt.c.prices }) ?? 0;
    addCost(rt, cost);
  }

  function trackUtil(rt: Base, util: number, offered: number) {
    rt.st.peakUtil = Math.max(rt.st.peakUtil, util);
    rt.st.sumUtil += util;
    rt.st.nUtil++;
    rt.st.peakOffered = Math.max(rt.st.peakOffered, offered);
    rt.st.wUtil += util;
    rt.st.wUtilN++;
  }

  function addCost(rt: Base, usd: number) {
    const c = usd * rt.costFactor;
    rt.st.cost += c;
    rt.st.wCost += c;
    windowCost += c;
  }

  const severity: Record<Health, number> = { idle: 0, healthy: 1, warning: 2, saturated: 3, failed: 4 };
  function setHealth(rt: Base, h: Health, T: number, tickDt: number) {
    const st = rt.st;
    if (severity[h] > severity[st.wHealth]) st.wHealth = h;
    if (h === "saturated" || h === "failed") {
      if (h === "saturated") st.saturatedSec += tickDt;
      st.satRun += tickDt;
      st.okRun = 0;
      if (!st.inSat && st.satRun >= Math.min(60, 3 * tickDt)) {
        st.inSat = true;
        // One event per episode; episodes closer than 30 minutes are merged.
        if (T - st.lastSatEvent >= 1800) {
          st.lastSatEvent = T;
          pushEvent({
            t: T,
            component: rt.c.id,
            kind: "saturated",
            severity: "critical",
            message: `${rt.c.label}: ${h === "failed" ? "down" : `saturated (limited by ${st.limitedBy || "capacity"})`}`,
          });
        }
      }
    } else {
      st.satRun = 0;
      st.okRun += tickDt;
      // Hysteresis: recovered after 10 calm minutes.
      if (st.inSat && st.okRun >= Math.max(600, 3 * tickDt)) {
        st.inSat = false;
        pushEvent({ t: T, component: rt.c.id, kind: "recovered", severity: "info", message: `${rt.c.label}: recovered` });
      }
    }
    st.health = severity[h] > severity[st.health] ? h : st.health;
  }

  function stepLog(rt: LogRt, t: number, T: number) {
    const e = effects[rt.i];
    const tickDt = T - t;
    let inRec = 0;
    let inBytes = 0;
    const bw = uniformMoments(rt.produce.batchWindow ?? 0);
    const pMean = rt.produce.mean + bw.mean;
    const pVar = (rt.produce.cv * rt.produce.mean) ** 2 + bw.variance;
    if (rt.inbox.length) {
      if (rt.inbox.length > 1) rt.inbox.sort((x, y) => x.a - y.a);
      for (const c of rt.inbox) {
        c.mm += pMean;
        c.mv += pVar;
        inRec += c.n;
        inBytes += c.bytes;
        recordLatency(rt.i, c);
        rt.lastBirth = Math.max(rt.lastBirth, c.b1);
        if (rt.consumers.length === 0) delivered += c.n;
        for (const cons of rt.consumers) {
          const k = c.n * cons.flow.fraction;
          if (k > 1e-12) cons.fifo.push({ ...c, n: k, bytes: c.bytes * cons.flow.fraction });
        }
      }
      rt.inbox.length = 0;
      if (inRec > 0) rt.avgSize = ema(rt.avgSize, inBytes / inRec, 0.2);
    }
    rt.st.totalIn += inRec;
    rt.st.wIn += inRec;
    rt.writeEma = ema(rt.writeEma, inBytes / tickDt, Math.min(1, tickDt / 300));
    if (inBytes > 0) {
      const b = inBytes * rt.replication;
      rt.stored += b;
      if (Number.isFinite(rt.retention)) rt.storedLog.push({ t: T, b });
    }
    if (Number.isFinite(rt.retention)) {
      const cutoff = T - rt.retention;
      while (rt.storedHead < rt.storedLog.length && rt.storedLog[rt.storedHead].t < cutoff) {
        rt.stored -= rt.storedLog[rt.storedHead].b;
        rt.storedHead++;
      }
      if (rt.storedHead > 4096) {
        rt.storedLog = rt.storedLog.slice(rt.storedHead);
        rt.storedHead = 0;
      }
      for (const cons of rt.consumers) {
        const ev = cons.fifo.evictArrivedBefore(cutoff);
        if (ev.records > 0) {
          rt.st.lostRetention += ev.records;
          addLoss(rt, "retention", ev.records, t);
        }
      }
    }
    let maxLagRecords = 0;
    let maxLagSec = 0;
    let readRecords = 0;
    let readBytes = 0;
    const readMu = rt.readCap * e.cap;
    for (const cons of rt.consumers) {
      if (!cons.batch && readMu > 0) {
        const limit = Math.max(0, accept[cons.to]);
        const res = serve(cons.fifo, readMu, limit, t, T, cons.busy, (piece) => deliver(rt, cons.flow, piece));
        cons.busy = res.busyUntil;
        readRecords += res.served;
        readBytes += res.bytes;
      }
      const lagRec = cons.fifo.records;
      const lagSec = lagRec > 0 && !cons.batch ? T - (cons.fifo.oldestArrival() ?? T) : 0;
      maxLagRecords = Math.max(maxLagRecords, cons.batch ? 0 : lagRec);
      maxLagSec = Math.max(maxLagSec, lagSec);
    }
    rt.st.totalOut += readRecords;
    rt.st.wOut += readRecords;
    rt.st.maxBacklog = Math.max(rt.st.maxBacklog, maxLagRecords);
    rt.st.maxLag = Math.max(rt.st.maxLag, maxLagSec);
    rt.st.wBacklog = Math.max(rt.st.wBacklog, maxLagRecords);
    rt.st.wLag = Math.max(rt.st.wLag, maxLagSec);
    const ingestUtil = rt.ingestCap > 0 ? inRec / tickDt / rt.ingestCap : 0;
    trackUtil(rt, Math.min(1, ingestUtil), ingestUtil);
    if (e.cap <= 0) rt.st.downSec += tickDt;
    // The log itself is only unhealthy when producers are throttled or unread data nears expiry.
    let h: Health = inRec === 0 && maxLagRecords === 0 ? "idle" : "healthy";
    const retentionRisk = Number.isFinite(rt.retention) ? maxLagSec / rt.retention : 0;
    if (e.cap <= 0) h = "failed";
    else if (ingestUtil >= 0.999 || retentionRisk > 0.5) h = "saturated";
    else if (ingestUtil >= arch.settings.headroom || retentionRisk > 0.2) h = "warning";
    rt.st.limitedBy = ingestUtil >= 0.999 ? rt.lm.ingest(rt.c.params, { avgRecordSize: rt.avgSize, prices: rt.c.prices }).limitedBy : "consumers";
    setHealth(rt, h, T, tickDt);
    // Costs.
    const p = rt.c.params;
    const prefillNow = rt.retention <= SECONDS_PER_MONTH / 2 ? rt.prefill * Math.max(0, 1 - T / rt.retention) : rt.prefill;
    const lp = rt.c.prices;
    let cost = (rt.lm.hourly?.(p, lp) ?? 0) * (tickDt / 3600);
    cost += ((rt.stored + prefillNow) / 1e9) * rt.lm.storagePrice(p, lp) * (tickDt / SECONDS_PER_MONTH);
    if (inRec > 0) cost += rt.lm.writeCost?.(p, inRec, inBytes, lp) ?? 0;
    if (readRecords > 0) cost += rt.lm.readCost?.(p, readRecords, readBytes, lp) ?? 0;
    addCost(rt, cost);
  }

  // ---- batch
  const allRuns: BatchRunRecord[] = [];

  function triggerRun(rt: BatchRt, at: number) {
    if (rt.active) {
      rt.skipped++;
      return;
    }
    rt.lastTrigger = at;
    const cohorts: Cohort[] = rt.pending.takeArrivedBy(at);
    let readAmp = 1;
    for (const li of rt.logInputs) {
      cohorts.push(...li.consumer.fifo.takeArrivedBy(at));
      const amp = li.log.lm.readAmplification?.(li.log.c.params, li.log.writeEma) ?? 1;
      readAmp = Math.max(readAmp, amp);
    }
    let records = 0;
    let bytes = 0;
    for (const c of cohorts) {
      records += c.n;
      bytes += c.bytes;
    }
    const bm = rt.c.type.model.batch!;
    let refThroughput: number | undefined;
    const observedOn = str(rt.c.params, "observedOn", "");
    if (rt.pool && observedOn) refThroughput = rt.pool.wm.throughputAtSize(rt.pool.c.params, observedOn);
    const w = bm.work(rt.c.params, { records, bytes }, { resourceThroughput: rt.pool?.throughput, refThroughput, readAmplification: readAmp, prices: rt.c.prices });
    const record: BatchRunRecord = { job: rt.c.id, trigger: at, status: "waiting", attempts: 0, records, bytes, waitedForSlot: 0, waitedForWarehouse: 0, cost: 0 };
    allRuns.push(record);
    const run: Run = {
      job: rt,
      trigger: at,
      cohorts,
      records,
      bytes,
      work: Math.max(0, w.seconds),
      overhead: Math.max(0, w.overhead),
      scanned: w.scannedBytes,
      remaining: 0,
      attempt: 0,
      maxAttempts: rt.retries + 1,
      failAt: Infinity,
      state: "starting",
      readyAt: at,
      cursor: at,
      computeStart: at,
      slotWaitSince: at,
      queueWaitSince: at,
      rate: 0,
      detFail: bm.deterministicFailure?.(rt.c.params, { records, bytes }),
      holdsSlot: false,
      record,
    };
    rt.active = run;
    beginAttempt(run, at);
  }

  function beginAttempt(run: Run, at: number) {
    const rt = run.job;
    run.attempt++;
    run.record.attempts = run.attempt;
    run.remaining = run.work;
    run.failAt = run.detFail ? 0.5 : !det && rt.rng() < rt.failureRate ? rt.rng() : Infinity;
    run.cursor = at;
    if (rt.orch) {
      run.state = "slot";
      run.slotWaitSince = at;
      rt.orch.waiting.push(run);
      admitSlots(rt.orch, at);
    } else {
      run.state = "starting";
      run.computeStart = at;
      run.readyAt = at + run.overhead;
      if (run.record.start === undefined) run.record.start = at;
    }
  }

  function admitSlots(o: OrchRt, now: number) {
    while (o.used < o.slots && o.waiting.length) {
      const run = o.waiting.shift()!;
      o.used++;
      run.holdsSlot = true;
      run.record.waitedForSlot += Math.max(0, now - run.slotWaitSince);
      run.state = "starting";
      run.computeStart = now + o.startLatency;
      run.readyAt = now + o.startLatency + run.overhead;
      run.cursor = Math.max(run.cursor, now);
      if (run.record.start === undefined) run.record.start = run.computeStart;
    }
  }

  function poolCapacity(wh: WarehouseRt): number {
    return wh.units * wh.wm.maxConcurrencyPerUnit(wh.c.params);
  }

  function assignRates(wh: WarehouseRt) {
    const perUnit = Math.ceil(wh.running.length / Math.max(1, wh.units));
    const share = (1 - wh.qShare) / Math.max(1, perUnit);
    for (const r of wh.running) r.rate = share;
  }

  function admitPool(wh: WarehouseRt, now: number) {
    const maxConc = wh.wm.maxConcurrencyPerUnit(wh.c.params);
    while (wh.queue.length && wh.running.length >= poolCapacity(wh) && wh.units < wh.wm.maxUnits(wh.c.params)) wh.units++;
    while (wh.queue.length && wh.running.length < wh.units * maxConc) {
      const run = wh.queue.shift()!;
      run.state = "running";
      run.record.waitedForWarehouse += Math.max(0, now - run.queueWaitSince);
      run.cursor = Math.max(run.cursor, now);
      wh.running.push(run);
    }
    wh.busyThisTick = wh.busyThisTick || wh.running.length > 0;
    assignRates(wh);
  }

  function releaseResources(run: Run, at: number) {
    const rt = run.job;
    if (rt.pool) {
      const k = rt.pool.running.indexOf(run);
      if (k >= 0) rt.pool.running.splice(k, 1);
      const q = rt.pool.queue.indexOf(run);
      if (q >= 0) rt.pool.queue.splice(q, 1);
      if (rt.pool.running.length === 0) rt.pool.lastActiveEnd = Math.max(rt.pool.lastActiveEnd, at);
      admitPool(rt.pool, at);
    }
    if (rt.orch && run.holdsSlot) {
      run.holdsSlot = false;
      rt.orch.used--;
      admitSlots(rt.orch, at);
    }
  }

  function attemptCost(run: Run, end: number) {
    const rt = run.job;
    const bm = rt.c.type.model.batch!;
    let cost = 0;
    if (!rt.pool) cost += bm.runCost?.(rt.c.params, Math.max(0, end - run.computeStart), rt.c.prices) ?? 0;
    if (rt.pool && rt.pool.perTiB > 0) {
      const usd = (run.scanned / 2 ** 40) * rt.pool.perTiB;
      addCost(rt.pool, usd);
      run.record.cost += usd * rt.pool.costFactor;
    }
    if (cost > 0) {
      addCost(rt, cost);
      run.record.cost += cost * rt.costFactor;
    }
  }

  function completeRun(run: Run, at: number) {
    const rt = run.job;
    releaseResources(run, at);
    attemptCost(run, at);
    const usage = rt.c.type.model.usage?.(rt.c.params, { records: run.records, bytes: run.bytes, dt: 0, jobs: 1, busyServers: 0, prices: rt.c.prices }) ?? 0;
    if (usage > 0) {
      addCost(rt, usage);
      run.record.cost += usage * rt.costFactor;
    }
    run.record.status = "succeeded";
    run.record.end = at;
    rt.lastSuccessEnd = at;
    rt.active = undefined;
    rt.completions.push({ trigger: run.trigger, end: at, ok: true });
    rt.st.totalIn += run.records;
    // One output cohort per origin, released atomically at completion.
    const byOrigin = new Map<number, Cohort>();
    for (const c of run.cohorts) {
      const o = byOrigin.get(c.origin);
      if (!o) byOrigin.set(c.origin, { ...c, a: at, s: 0, durable: true });
      else {
        const n = o.n + c.n;
        o.mm = (o.mm * o.n + c.mm * c.n) / n;
        o.mv = (o.mv * o.n + c.mv * c.n) / n;
        o.n = n;
        o.bytes += c.bytes;
        o.b0 = Math.min(o.b0, c.b0);
        o.b1 = Math.max(o.b1, c.b1);
      }
    }
    for (const c of byOrigin.values()) {
      recordLatency(rt.i, c);
      rt.lastBirth = Math.max(rt.lastBirth, c.b1);
      routeOut(rt, c, 1);
    }
    pushEvent({ t: at, component: rt.c.id, kind: "run_succeeded", severity: "info", message: `${rt.c.label}: run finished in ${formatDuration(at - run.trigger)}${run.attempt > 1 ? ` after ${run.attempt} attempts` : ""}` });
  }

  function failAttempt(run: Run, at: number) {
    const rt = run.job;
    releaseResources(run, at);
    attemptCost(run, at);
    if (run.attempt < run.maxAttempts) {
      // Deterministic failures (OOM) fail again: retries only burn time and money, as in real life.
      run.state = "retry";
      run.readyAt = at + rt.retryDelay;
      run.cursor = at;
      return;
    }
    run.record.status = "failed";
    run.record.end = at;
    run.record.failure = run.detFail ?? "random failure after retries";
    rt.active = undefined;
    rt.completions.push({ trigger: run.trigger, ok: false });
    for (let k = run.cohorts.length - 1; k >= 0; k--) rt.pending.unshift(run.cohorts[k]);
    pushEvent({ t: at, component: rt.c.id, kind: "run_failed", severity: "critical", message: `${rt.c.label}: run failed after ${run.attempt} attempt(s)${run.detFail ? ` (${run.detFail})` : ""}` });
  }

  function advanceRun(run: Run, t: number, T: number) {
    let now = Math.max(t, run.cursor);
    for (let guard = 0; guard < 50 && now < T - 1e-9; guard++) {
      const rt = run.job;
      if (rt.active !== run) return;
      if (run.state === "slot" || run.state === "queued") break;
      if (run.state === "retry") {
        if (run.readyAt > T) break;
        now = Math.max(now, run.readyAt);
        beginAttempt(run, now);
        continue;
      }
      if (run.state === "starting") {
        if (run.readyAt > T) break;
        now = Math.max(now, run.readyAt);
        if (rt.pool) {
          run.state = "queued";
          run.queueWaitSince = now;
          rt.pool.queue.push(run);
          admitPool(rt.pool, now);
          rt.pool.maxQueued = Math.max(rt.pool.maxQueued, rt.pool.queue.length);
          if ((run.state as Run["state"]) !== "running") break;
        } else run.state = "running";
        continue;
      }
      // running
      const rate = rt.pool ? run.rate : 1;
      if (rate <= 0) break;
      const workBeforeFail = Number.isFinite(run.failAt) ? run.remaining - run.work * (1 - run.failAt) : Infinity;
      const avail = (T - now) * rate;
      if (workBeforeFail <= avail && workBeforeFail >= 0) {
        failAttempt(run, now + workBeforeFail / rate);
        now = now + workBeforeFail / rate;
        if (rt.active !== run) return;
        continue;
      }
      if (run.remaining <= avail) {
        completeRun(run, now + run.remaining / rate);
        return;
      }
      run.remaining -= avail;
      now = T;
    }
    run.cursor = Math.max(run.cursor, now);
  }

  function stepBatch(rt: BatchRt, t: number, T: number) {
    const fixed = rt.c.type.model.hourly?.(rt.c.params, { instances: 1, prices: rt.c.prices }) ?? 0;
    if (fixed > 0) addCost(rt, fixed * ((T - t) / 3600));
    if (rt.inbox.length) {
      for (const c of rt.inbox) rt.pending.pushOrdered(c);
      rt.inbox.length = 0;
    }
    if (rt.schedule) {
      while (rt.nextTrigger < T) {
        if (rt.nextTrigger >= t - 1e-9) {
          triggerRun(rt, rt.nextTrigger);
          if (rt.active) advanceRun(rt.active, rt.nextTrigger, T);
        }
        rt.nextTrigger += rt.schedule.every;
      }
    } else if (rt.parents.length) {
      let ready = Infinity;
      for (const p of rt.parents) ready = Math.min(ready, (rts[p] as BatchRt).lastSuccessEnd);
      if (Number.isFinite(ready) && ready > rt.lastTrigger && ready <= T) triggerRun(rt, Math.max(ready, t));
    }
    if (rt.active) advanceRun(rt.active, t, T);
    const backlog = rt.pending.records + rt.logInputs.reduce((s, li) => s + li.consumer.fifo.records, 0);
    rt.st.maxBacklog = Math.max(rt.st.maxBacklog, backlog);
    rt.st.wBacklog = Math.max(rt.st.wBacklog, backlog);
    const running = !!rt.active && rt.active.state === "running";
    trackUtil(rt, running ? 1 : 0, running ? 1 : 0);
    rt.st.wInst = running ? 1 : 0;
    setHealth(rt, rt.active?.state === "retry" ? "warning" : running ? "healthy" : "idle", T, T - t);
  }

  function stepWarehouse(wh: WarehouseRt, t: number, T: number) {
    const tickDt = T - t;
    const p = wh.c.params;
    const S = wh.wm.autoSuspend(p);
    let qps = 0;
    let rhoQ = 0;
    for (const q of wh.queryLoads) {
      const rate = q.qps * activityMultiplier(q.profile, t);
      qps += rate;
      rhoQ += (rate * (q.scan / Math.max(1, wh.throughput))) / Math.max(1, wh.units);
    }
    // Multi-cluster scaling for query load and queued jobs.
    const maxConc = wh.wm.maxConcurrencyPerUnit(p);
    const neededJobs = Math.ceil((wh.running.length + wh.queue.length) / maxConc);
    const neededQ = rhoQ > 0.75 ? wh.units + 1 : rhoQ < 0.3 ? wh.units - 1 : wh.units;
    wh.units = Math.min(wh.wm.maxUnits(p), Math.max(wh.wm.minUnits(p), neededJobs, neededQ));
    wh.qShare = Math.min(0.8, rhoQ);
    admitPool(wh, t);
    const busy = wh.busyThisTick || wh.running.length > 0;
    let awakeFrac: number;
    if (busy) {
      awakeFrac = 1;
      wh.lastActiveEnd = Math.max(wh.lastActiveEnd, T);
    } else if (qps > 0 && S > 0) {
      awakeFrac = 1 - Math.exp(-qps * S);
      if (awakeFrac > 0.5) wh.lastActiveEnd = T;
    } else {
      awakeFrac = S > 0 ? Math.min(1, Math.max(0, (wh.lastActiveEnd + S - t) / tickDt)) : 0;
    }
    const always = wh.wm.alwaysOnUnits(p);
    const billedUnits = Math.max(always, wh.units * awakeFrac);
    let cost = (billedUnits * wh.hourly + wh.fixedHourly) * (tickDt / 3600);
    if (awakeFrac > 0 && !wh.awake) {
      wh.awake = true;
      wh.awakeSince = t;
    } else if (awakeFrac === 0 && wh.awake) {
      wh.awake = false;
      const dur = t - wh.awakeSince;
      if (dur < wh.wm.minBillSeconds) cost += (wh.wm.minBillSeconds - dur) * wh.units * (wh.hourly / 3600);
    }
    if (wh.perTiB > 0 && qps > 0) {
      for (const q of wh.queryLoads) cost += ((q.qps * activityMultiplier(q.profile, t) * tickDt * q.scan) / 2 ** 40) * wh.perTiB;
    }
    wh.awakeSec += awakeFrac * tickDt;
    addCost(wh, cost);
    // Query latency on the warehouse (processor sharing with running jobs).
    if (qps > 0) {
      const perUnitJobs = wh.running.length / Math.max(1, wh.units);
      for (const q of wh.queryLoads) {
        const rate = q.qps * activityMultiplier(q.profile, t);
        if (rate <= 0) continue;
        const work = q.scan / Math.max(1, wh.throughput);
        const mean = (work * (1 + perUnitJobs)) / (1 - Math.min(0.95, rhoQ)) + (wh.awake ? 0 : 1.5);
        for (let k = 0; k < 3; k++) q.hist.add(gammaMeanVar(sampleRng, mean, mean * mean), (rate * tickDt) / 3);
      }
    }
    const util = Math.min(1, (busy ? Math.min(1, wh.running.length / Math.max(1, wh.units)) : 0) + rhoQ);
    trackUtil(wh, util, wh.queue.length > 0 ? 1.2 : util);
    wh.st.instMin = Math.min(wh.st.instMin, wh.units);
    wh.st.instMax = Math.max(wh.st.instMax, wh.units);
    wh.st.wInst = wh.units;
    wh.st.wBacklog = Math.max(wh.st.wBacklog, wh.queue.length);
    wh.st.maxBacklog = Math.max(wh.st.maxBacklog, wh.queue.length);
    setHealth(wh, wh.queue.length > 0 ? "saturated" : busy || qps > 0 ? "healthy" : "idle", T, tickDt);
    wh.busyThisTick = false;
  }

  function stepOrch(o: OrchRt, t: number, T: number) {
    admitSlots(o, t);
    addCost(o, o.hourly * ((T - t) / 3600));
    const util = o.used / Math.max(1, o.slots);
    trackUtil(o, util, o.waiting.length > 0 ? 1.2 : util);
    o.st.wInst = o.used;
    o.st.wBacklog = Math.max(o.st.wBacklog, o.waiting.length);
    o.st.maxBacklog = Math.max(o.st.maxBacklog, o.waiting.length);
    setHealth(o, o.waiting.length > 0 ? "saturated" : o.used > 0 ? "healthy" : "idle", T, T - t);
  }

  // ---------------------------------------------------------------- main loop
  const pools = rts.filter((r) => r.kind === "warehouse" || r.kind === "orchestrator");
  for (let k = 0; k < ticks; k++) {
    const t = k * dt;
    const T = Math.min(H, t + dt);
    const tickDt = T - t;
    computeEffects(t);
    if (hosts.length) stepHosts(t, T);

    for (const rt of rts) {
      if (rt.kind === "server" || rt.kind === "sink") {
        if (!det && rt.mtbf > 0 && t >= rt.downUntil && rt.rng() < tickDt / rt.mtbf) {
          rt.downUntil = t + rt.restart;
          if (rt.checkpoint > 0) rt.replay += (rt.checkpoint / 2) * rt.arrEma;
          pushEvent({ t, component: rt.c.id, kind: "crash", severity: "warning", message: `${rt.c.label}: crashed, restarting in ${formatDuration(rt.restart)}${rt.checkpoint > 0 ? `, replaying ~${formatDuration(rt.checkpoint / 2)} of input` : ""}` });
        }
        if (rt.auto) updateAutoscale(rt, t);
        computeServerCapacity(rt, t);
      } else if (rt.kind === "log") {
        rt.ingestCap = rt.lm.ingest(rt.c.params, { avgRecordSize: rt.avgSize, prices: rt.c.prices }).recordsPerSec;
        rt.readCap = rt.lm.readPerConsumer(rt.c.params, { avgRecordSize: rt.avgSize, consumers: Math.max(1, rt.consumers.length), prices: rt.c.prices });
      }
    }
    for (const p of pools) {
      if (p.kind === "orchestrator") stepOrch(p, t, T);
    }

    // Reverse pass: how much each component can accept this tick (backpressure).
    for (let j = order.length - 1; j >= 0; j--) {
      const i = order[j];
      const rt = rts[i];
      switch (rt.kind) {
        case "server":
        case "sink": {
          if (rt.onFull === "drop") {
            accept[i] = Infinity;
            break;
          }
          const free = Math.max(0, rt.bufferSeconds * Math.max(rt.nominalMu, 1e-9) - rt.fifo.records);
          const drain = Math.min(rt.mu * tickDt, downstreamLimit(rt));
          accept[i] = free + drain;
          break;
        }
        case "log":
          accept[i] = rt.ingestCap * effects[i].cap * tickDt;
          break;
        default:
          accept[i] = Infinity;
      }
    }

    for (const i of order) {
      const rt = rts[i];
      switch (rt.kind) {
        case "source":
          stepSource(rt, t, T);
          break;
        case "server":
        case "sink":
          stepServer(rt, t, T);
          break;
        case "log":
          stepLog(rt, t, T);
          break;
        case "batch":
          stepBatch(rt, t, T);
          break;
      }
    }
    for (const p of pools) if (p.kind === "warehouse") stepWarehouse(p, t, T);

    for (const s of freshnessSlos) {
      const rt = rts[idxOf.get(s.target!)!];
      if (Number.isFinite(rt.lastBirth)) freshMax.set(s.name, Math.max(freshMax.get(s.name)!, T - rt.lastBirth));
    }

    // Sampling.
    windowTicks++;
    if (maxPoints > 0 && (windowTicks >= sampleEvery || k === ticks - 1)) {
      const span = windowTicks * dt;
      seriesT.push(T);
      seriesCost.push((windowCost * arch.settings.fx) / (span / 3600));
      for (const rt of rts) {
        const s = rt.series!;
        const st = rt.st;
        s.inRate.push(st.wIn / span);
        s.outRate.push(st.wOut / span);
        s.backlog.push(st.wBacklog);
        s.lag.push(st.wLag);
        s.utilization.push(st.wUtilN > 0 ? st.wUtil / st.wUtilN : 0);
        s.instances.push(st.wInst);
        s.costRate.push((st.wCost * arch.settings.fx) / (span / 3600));
        s.health.push(st.wHealth);
        st.wIn = 0;
        st.wOut = 0;
        st.wBacklog = 0;
        st.wLag = 0;
        st.wUtil = 0;
        st.wUtilN = 0;
        st.wCost = 0;
        st.wHealth = "idle";
      }
      for (const s of latencySlos) {
        const w = sloWindow.get(s.name)!;
        seriesSlo[s.name].push(w.total > 0 ? w.quantile(s.quantile) : NaN);
        sloWindow.set(s.name, new Histogram());
      }
      for (const s of freshnessSlos) {
        const rt = rts[idxOf.get(s.target!)!];
        seriesFresh[s.name].push(Number.isFinite(rt.lastBirth) ? T - rt.lastBirth : NaN);
      }
      windowTicks = 0;
      windowCost = 0;
    }
  }

  // ---------------------------------------------------------------- results
  // Traffic beyond the monthly quota, billed on the month this horizon extrapolates to.
  const monthOf = SECONDS_PER_MONTH / H;
  const overage = new Map<string, number>();
  for (const h of hosts) {
    const monthly = overageMonthly(h.spec, h.egress * monthOf);
    overage.set(h.c.id, monthly);
    if (monthly > 0) addCost(h, monthly / monthOf);
  }
  const fx = arch.settings.fx;
  const horizonCost = rts.reduce((s, rt) => s + rt.st.cost, 0) * fx;
  const monthFactor = SECONDS_PER_MONTH / H;
  const costByComponent: Record<string, number> = {};
  for (const rt of rts) costByComponent[rt.c.id] = rt.st.cost * fx * monthFactor;
  const monthlyCost = horizonCost * monthFactor;

  const nodes: NodeSummary[] = rts.map((rt) => {
    const st = rt.st;
    const summary: NodeSummary = {
      id: rt.c.id,
      label: rt.c.label,
      type: rt.c.typeId,
      kind: rt.c.type.kind,
      family: rt.c.type.family,
      inRecords: st.totalIn,
      outRecords: st.totalOut,
      peakUtilization: st.peakUtil,
      avgUtilization: st.nUtil > 0 ? st.sumUtil / st.nUtil : 0,
      peakOfferedLoad: st.peakOffered,
      maxBacklog: st.maxBacklog,
      maxLagSeconds: st.maxLag,
      dropped: st.dropped,
      lostToRetention: st.lostRetention,
      errorsRouted: st.errorsRouted,
      errorsLost: st.errorsLost,
      timeouts: st.timeouts,
      retryExhausted: st.retryExhausted,
      cost: st.cost * fx,
      monthlyCost: st.cost * fx * monthFactor,
      instancesMin: Number.isFinite(st.instMin) ? st.instMin : 0,
      instancesMax: st.instMax,
      limitedBy: st.limitedBy,
      saturatedSeconds: st.saturatedSec,
      downSeconds: st.downSec,
      health: st.health,
    };
    if (rt.kind === "warehouse") {
      summary.awakeSeconds = rt.awakeSec;
      summary.maxQueued = rt.maxQueued;
    }
    if (rt.kind === "host") {
      summary.server = {
        cpuPeak: rt.cpuPeak,
        minFactor: rt.minFactor,
        memPeakGb: rt.memPeak,
        memAvailableGb: rt.availMem,
        diskPeakGb: rt.diskPeak,
        diskGb: rt.spec.diskGb,
        egressBytes: rt.egress,
        egressMonthlyBytes: rt.egress * monthOf,
        overageMonthly: (overage.get(rt.c.id) ?? 0) * fx,
        oomKills: rt.oomKills,
      };
    }
    return summary;
  });
  for (const rt of rts) {
    if (rt.kind !== "warehouse") continue;
    for (const q of rt.queryLoads) {
      const n = nodes[q.sink.i];
      n.queryLatencyP95 = q.hist.total > 0 ? q.hist.quantile(0.95) : undefined;
    }
  }

  const slos: SloResult[] = arch.slos.map((s) => evaluateSlo(s));
  function evaluateSlo(s: ResolvedSlo): SloResult {
    switch (s.type) {
      case "latency": {
        const h = sloHists.get(s.name)!;
        const v = h.total > 0 ? h.quantile(s.quantile) : Infinity;
        const q = `p${Math.round(s.quantile * 1000) / 10}`;
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? `${q} latency ${s.from} → ${s.to}`,
          value: v,
          threshold: s.threshold,
          pass: v <= s.threshold,
          unit: "seconds",
          detail: h.total > 0 ? `${q} ${formatDuration(v)} (p50 ${formatDuration(h.quantile(0.5))}, max ${formatDuration(h.max)}) vs target ${formatDuration(s.threshold)}` : "no data reached the target",
        };
      }
      case "freshness": {
        const v = freshMax.get(s.name) ?? Infinity;
        const rt = rts[idxOf.get(s.target!)!];
        const value = Number.isFinite(rt.lastBirth) ? v : Infinity;
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? `data at ${s.target} never older than ${formatDuration(s.threshold)}`,
          value,
          threshold: s.threshold,
          pass: value <= s.threshold,
          unit: "seconds",
          detail: Number.isFinite(value) ? `worst staleness ${formatDuration(value)} vs ${formatDuration(s.threshold)}` : "no data ever arrived",
        };
      }
      case "deadline": {
        const rt = rts[idxOf.get(s.target!)!] as BatchRt;
        let worst = -Infinity;
        let misses = 0;
        let daysChecked = 0;
        for (let d = 0; d * 86400 + s.threshold <= H; d++) {
          daysChecked++;
          const dayStart = d * 86400;
          const ok = rt.completions.find((c) => c.ok && c.end !== undefined && c.trigger >= dayStart && c.trigger < dayStart + 86400);
          const end = ok?.end;
          if (end === undefined || end - dayStart > s.threshold) {
            misses++;
            worst = Math.max(worst, end !== undefined ? end - dayStart : Infinity);
            pushEvent({ t: dayStart + s.threshold, component: s.target, kind: "deadline_missed", severity: "critical", message: `${s.target} missed its ${formatTimeOfDay(s.threshold)} deadline${end !== undefined ? ` (finished ${formatSimClock(end)})` : " (did not finish)"}` });
          } else worst = Math.max(worst, end - dayStart);
        }
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? `${s.target} finished by ${formatTimeOfDay(s.threshold)}`,
          value: worst,
          threshold: s.threshold,
          pass: daysChecked > 0 && misses === 0,
          unit: "time",
          detail:
            daysChecked === 0
              ? "horizon too short to evaluate"
              : misses === 0
                ? `latest completion ${formatTimeOfDay(worst)} (deadline ${formatTimeOfDay(s.threshold)})`
                : `${misses}/${daysChecked} day(s) missed${Number.isFinite(worst) ? `, latest ${formatTimeOfDay(worst)}` : ", a run did not finish"}`,
        };
      }
      case "data_loss": {
        const value = s.ratio ? loss.total / Math.max(1, produced) : loss.total;
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? (s.ratio ? `lost records ≤ ${(s.threshold * 100).toFixed(3)}%` : `lost records ≤ ${s.threshold}`),
          value,
          threshold: s.threshold,
          pass: value <= s.threshold + 1e-9,
          unit: s.ratio ? "ratio" : "records",
          detail: `${formatNumber(loss.total)} records lost of ${formatNumber(produced)} produced`,
        };
      }
      case "cost":
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? `monthly cost ≤ ${formatNumber(s.threshold)} ${arch.settings.currency}`,
          value: monthlyCost,
          threshold: s.threshold,
          pass: monthlyCost <= s.threshold,
          unit: "money",
          detail: `projected ${formatNumber(monthlyCost)} ${arch.settings.currency}/month`,
        };
      case "query_latency": {
        const sinkIdx = idxOf.get(s.target!)!;
        let hist: Histogram | undefined;
        for (const rt of rts) if (rt.kind === "warehouse") for (const q of rt.queryLoads) if (q.sink.i === sinkIdx) hist = q.hist;
        const v = hist && hist.total > 0 ? hist.quantile(s.quantile) : 0;
        const q = `p${Math.round(s.quantile * 1000) / 10}`;
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? `${q} dashboard query latency on ${s.target}`,
          value: v,
          threshold: s.threshold,
          pass: v <= s.threshold,
          unit: "seconds",
          detail: hist && hist.total > 0 ? `${q} ${formatDuration(v)} over ${formatNumber(hist.total)} queries` : "no queries ran",
        };
      }
      case "availability": {
        const rt = rts[idxOf.get(s.target!)!];
        const value = 1 - rt.st.downSec / H;
        return {
          name: s.name,
          type: s.type,
          description: s.description ?? `${s.target} available ≥ ${(s.threshold * 100).toFixed(2)}%`,
          value,
          threshold: s.threshold,
          pass: value >= s.threshold,
          unit: "ratio",
          detail: `down ${formatDuration(rt.st.downSec)} of ${formatDuration(H)}`,
        };
      }
    }
  }

  events.sort((a, b) => a.t - b.t);
  const latency: SimResult["latency"] = {};
  for (const [k, h] of sloHists) latency[k] = h.toJSON();

  return {
    architecture: arch.name,
    scenario: scenario.name,
    seed,
    horizon: H,
    tick: dt,
    currency: arch.settings.currency,
    horizonCost,
    monthlyCost,
    costByComponent,
    produced,
    delivered,
    lost: loss,
    nodes,
    slos,
    latency,
    events,
    series: {
      t: seriesT,
      nodes: Object.fromEntries(rts.filter((r) => r.series).map((r) => [r.c.id, r.series!])),
      slo: seriesSlo,
      freshness: seriesFresh,
      costRate: seriesCost,
    },
    batchRuns: allRuns.slice(0, 2000),
    warnings,
    durationMs: Date.now() - startedAt,
  };
}

function incidentLabel(inc: ResolvedIncident): string {
  const what: Record<string, string> = {
    outage: "outage",
    degradation: `degradation to ${Math.round(inc.factor * 100)}% capacity`,
    capacity_cut: `capacity cut to ${Math.round(inc.factor * 100)}%`,
    az_outage: `availability zone ${inc.az} down`,
    upstream_delay: "upstream delayed",
    poison_messages: `poison messages (${(inc.fraction * 100).toFixed(2)}%)`,
    schema_drift: `schema drift (${(inc.fraction * 100).toFixed(1)}% invalid)`,
    rate_limit_cut: `rate limit cut to ${Math.round(inc.factor * 100)}%`,
    hot_key: `hot key carrying ${Math.round(inc.keyShare * 100)}% of traffic`,
  };
  return `${inc.description ?? `${inc.target ?? inc.az}: ${what[inc.type]}`}`;
}
