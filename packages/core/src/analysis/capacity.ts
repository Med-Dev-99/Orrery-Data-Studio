import type { ResolvedArchitecture } from "../spec/types";
import { getScenario } from "../spec/resolve";
import { allPaths, buildTopology } from "../engine/graph";
import { propagateRates } from "../engine/flowrates";
import { gammaQuantileMoments } from "../engine/queueing";
import { effectiveTraffic, trafficStats } from "../engine/traffic";
import { scheduleOf } from "../engine/simulate";
import { formatDuration, formatNumber, formatPct, formatTimeOfDay } from "../units";
import { analyze, nearestBatchParents, type AnalyticResult } from "./analytic";
import { capacityKnob } from "./review";

// ------------------------------------------------------------------ load ladder

export interface LadderPoint {
  multiplier: number;
  /** Total records/s produced by all sources at peak at this multiplier. */
  peakRate: number;
  maxRho: number;
  bottleneck?: string;
  monthlyCost: number;
  /** SLO values (seconds, time, money...) keyed by SLO name. */
  slos: Record<string, number>;
  failing: string[];
}

export interface BreakPoint {
  component: string;
  label: string;
  kind: string;
  /** Traffic multiplier (× today's peak) at which demand reaches capacity; Infinity if beyond the ladder. */
  multiplier: number;
  /** Multiplier at which it crosses the headroom target. */
  warnAt: number;
  rhoNow: number;
  limitedBy: string;
  /** The knob that raises its capacity (parallelism, replicas, shards...). */
  knob?: string;
}

export interface LoadLadderResult {
  scenario: string;
  currency: string;
  headroom: number;
  peakRate: number;
  points: LadderPoint[];
  /** Components in the order they break as traffic grows (each assuming everything upstream keeps up). */
  breaks: BreakPoint[];
  sloBreaks: Array<{ slo: string; multiplier: number }>;
  /** Largest multiplier with no saturated component and every SLO passing. */
  maxSustainable: number;
  summary: string;
}

const GRID = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 13, 16, 20, 25, 32, 40, 50];

/**
 * Stress test on the analytic tier: scale every source from a quarter of today's peak to `max`× and record when each
 * component saturates (in the order they would break if the ones before were fixed), when each SLO fails and what the
 * design costs on the way. Answers "how much growth or a marketing spike can we take, and what breaks first?".
 */
export function loadLadder(arch: ResolvedArchitecture, opts: { scenario?: string; max?: number } = {}): LoadLadderResult {
  const scenario = getScenario(arch, opts.scenario);
  const max = opts.max ?? 20;
  const topo = buildTopology(arch);
  const peakMult = new Map<string, number>();
  for (const c of arch.components) if (c.type.kind === "source") peakMult.set(c.id, trafficStats(effectiveTraffic(c, scenario), scenario.horizon).peak);
  // Offered load with no capacity caps: what each component would receive if everything upstream kept up.
  const offered = propagateRates(arch, topo, (c) => c.type.model.source!.rate(c.params) * (peakMult.get(c.id) ?? 1));
  let peakRate = 0;
  for (const c of arch.components) if (c.type.kind === "source") peakRate += offered.outRecords.get(c.id) ?? 0;

  const grid = [...new Set([...GRID.filter((m) => m <= max), max])].sort((a, b) => a - b);
  const runs = grid.map((m) => ({ m, peak: analyze(arch, { scenario: scenario.name, load: "peak", multiplier: m }), avg: analyze(arch, { scenario: scenario.name, load: "avg", multiplier: m }) }));
  const points: LadderPoint[] = runs.map(({ m, peak, avg }) => {
    const slos: Record<string, number> = {};
    const failing: string[] = [];
    for (const s of peak.slos) {
      const v = s.type === "cost" ? avg.monthlyCost : s.value;
      slos[s.name] = v;
      const pass = s.type === "cost" ? v <= s.threshold : s.pass;
      if (!pass) failing.push(s.name);
    }
    return { multiplier: m, peakRate: peakRate * m, maxRho: peak.maxRho, bottleneck: peak.bottleneck?.id, monthlyCost: avg.monthlyCost, slos, failing };
  });

  const rhoU = (r: AnalyticResult, id: string, m: number) => {
    const n = r.byId.get(id)!;
    if (n.kind === "batch") return n.rho;
    if (!Number.isFinite(n.mu) || n.mu <= 0) return n.mu === 0 && (offered.inRecords.get(id) ?? 0) > 0 ? Infinity : 0;
    return ((offered.inRecords.get(id) ?? 0) * m) / n.mu;
  };
  const crossing = (vals: number[], level: number): number => {
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] >= level) {
        if (i === 0) return grid[0] * Math.min(1, level / Math.max(1e-9, vals[0]));
        const a = vals[i - 1];
        const b = vals[i];
        if (!Number.isFinite(b) || b === a) return grid[i];
        return grid[i - 1] + ((level - a) * (grid[i] - grid[i - 1])) / (b - a);
      }
    }
    return Infinity;
  };
  const breaks: BreakPoint[] = [];
  const base = analyze(arch, { scenario: scenario.name, load: "peak" });
  for (const c of arch.components) {
    const k = c.type.kind;
    if (k === "source" || k === "pool") continue;
    if ((offered.inRecords.get(c.id) ?? 0) <= 0 && k !== "batch") continue;
    const vals = runs.map((r) => rhoU(r.peak, c.id, r.m));
    const n = base.byId.get(c.id)!;
    breaks.push({
      component: c.id,
      label: c.label,
      kind: k,
      multiplier: crossing(vals, 1),
      warnAt: crossing(vals, arch.settings.headroom),
      rhoNow: rhoU(base, c.id, 1),
      limitedBy: n.limitedBy,
      knob: capacityKnob(c)?.key,
    });
  }
  breaks.sort((a, b) => a.multiplier - b.multiplier || b.rhoNow - a.rhoNow);

  // SLO failures: first failing grid point, refined by bisection on the analytic tier.
  const sloBreaks: LoadLadderResult["sloBreaks"] = [];
  for (const s of arch.slos) {
    if (s.type === "availability") continue;
    const i = points.findIndex((p) => p.failing.includes(s.name));
    if (i < 0) continue;
    if (i === 0) {
      sloBreaks.push({ slo: s.name, multiplier: grid[0] });
      continue;
    }
    let lo = grid[i - 1];
    let hi = grid[i];
    const fails = (m: number) => {
      if (s.type === "cost") return analyze(arch, { scenario: scenario.name, load: "avg", multiplier: m }).monthlyCost > s.threshold;
      return !analyze(arch, { scenario: scenario.name, load: "peak", multiplier: m }).slos.find((x) => x.name === s.name)!.pass;
    };
    for (let k = 0; k < 7; k++) {
      const mid = (lo + hi) / 2;
      if (fails(mid)) hi = mid;
      else lo = mid;
    }
    sloBreaks.push({ slo: s.name, multiplier: hi });
  }
  sloBreaks.sort((a, b) => a.multiplier - b.multiplier);
  const firstBreak = breaks[0]?.multiplier ?? Infinity;
  const firstSlo = sloBreaks.filter((x) => arch.slos.find((s) => s.name === x.slo)!.type !== "cost")[0]?.multiplier ?? Infinity;
  const maxSustainable = Math.min(firstBreak, firstSlo);
  const x = (m: number) => (Number.isFinite(m) ? `${m >= 10 ? m.toFixed(0) : m.toFixed(2)}×` : `beyond ${max}×`);
  const order = breaks.filter((b) => Number.isFinite(b.multiplier)).slice(0, 4);
  const summary = [
    Number.isFinite(maxSustainable)
      ? maxSustainable < 1
        ? `Already over the limit: the design breaks at ${x(maxSustainable)} of today's peak (${formatNumber(peakRate)} records/s).`
        : `Holds up to ${x(maxSustainable)} today's peak (≈ ${formatNumber(peakRate * maxSustainable)} records/s at peak, ${formatPct(maxSustainable - 1)} more than now).`
      : `Holds beyond ${max}× today's peak.`,
    order.length ? `Breaking order: ${order.map((b) => `${b.label} at ${x(b.multiplier)}`).join(", then ")}.` : "",
    sloBreaks.length ? `First SLO to fail: ${sloBreaks[0].slo} at ${x(sloBreaks[0].multiplier)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { scenario: scenario.name, currency: arch.settings.currency, headroom: arch.settings.headroom, peakRate, points, breaks, sloBreaks, maxSustainable, summary };
}

// ------------------------------------------------------------------ SLO budget (where the time goes)

export interface BudgetItem {
  component: string;
  label: string;
  kind: string;
  /** What this hop contributes: queueing + processing, batching window, network, schedule wait, run time. */
  what: string;
  /** Seconds this hop adds (mean for latency SLOs, worst case for freshness, run time for deadlines). */
  seconds: number;
  share: number;
  /** For latency SLOs: the percentile if this hop took no time (what optimising it can buy). */
  without?: number;
  /** Deadlines: start and end (seconds after midnight). */
  start?: number;
  end?: number;
}

export interface SloBudget {
  slo: string;
  type: string;
  threshold: number;
  value: number;
  pass: boolean;
  path: string[];
  items: BudgetItem[];
  summary: string;
}

/** Breaks an SLO down hop by hop: where a latency percentile, a staleness or a deadline is spent. */
export function sloBudget(arch: ResolvedArchitecture, name: string, opts: { scenario?: string; peak?: AnalyticResult } = {}): SloBudget {
  const s = arch.slos.find((x) => x.name === name);
  if (!s) throw new Error(`Unknown SLO "${name}"`);
  const peak = opts.peak ?? analyze(arch, { scenario: opts.scenario, load: "peak" });
  const topo = buildTopology(arch);
  const res = peak.slos.find((x) => x.name === name)!;
  const label = (id: string) => arch.byId.get(id)?.label ?? id;
  const flowLat = (a: string, b: string) => (topo.outFlows.get(a) ?? []).find((f) => f.to === b)?.latency ?? 0;
  if (s.type === "latency") {
    const p = peak.paths.find((x) => x.slo === name);
    if (!p) return { slo: name, type: s.type, threshold: s.threshold, value: res.value, pass: res.pass, path: [], items: [], summary: "no path" };
    const items: BudgetItem[] = [];
    for (let i = 0; i < p.path.length; i++) {
      const id = p.path[i];
      const n = peak.byId.get(id)!;
      if (i > 0) {
        const fl = flowLat(p.path[i - 1], id);
        if (fl > 0) items.push({ component: id, label: `${label(p.path[i - 1])} → ${label(id)}`, kind: "network", what: "network hop", seconds: fl, share: 0, without: gammaQuantileMoments(s.quantile, p.mean - fl, p.variance) });
      }
      if (n.kind === "source") continue;
      const sat = n.saturated || n.rhoEffective >= 1;
      items.push({
        component: id,
        label: label(id),
        kind: n.kind,
        what: sat ? "saturated: queue grows without bound" : n.kind === "log" ? "produce + batching window" : n.kind === "batch" ? "waits for the next run + run time" : n.rho > 0.7 ? `processing + queueing at ${formatPct(n.rho)} utilisation` : "processing",
        seconds: sat ? Infinity : n.latencyMean,
        share: 0,
        without: p.saturated ? undefined : gammaQuantileMoments(s.quantile, Math.max(0, p.mean - n.latencyMean), Math.max(0, p.variance - n.latencyVar)),
      });
    }
    const total = items.reduce((x, it) => x + (Number.isFinite(it.seconds) ? it.seconds : 0), 0) || 1;
    for (const it of items) it.share = Number.isFinite(it.seconds) ? it.seconds / total : 1;
    const top = items.filter((it) => Number.isFinite(it.seconds)).sort((a, b) => b.seconds - a.seconds)[0];
    const summary = p.saturated
      ? `${items.find((it) => !Number.isFinite(it.seconds))?.label ?? "A hop"} is saturated at peak, so the latency is unbounded.`
      : `p${Math.round(s.quantile * 100)} ${formatDuration(p.quantileValue)} against ${formatDuration(s.threshold)}. ${top ? `${top.label} takes ${formatPct(top.share)} of the mean (${formatDuration(top.seconds)}); without it p${Math.round(s.quantile * 100)} would be ${formatDuration(top.without ?? 0)}.` : ""}`;
    return { slo: name, type: s.type, threshold: s.threshold, value: p.quantileValue, pass: res.pass, path: p.path, items, summary };
  }
  if (s.type === "freshness") {
    let worst: { age: number; path: string[]; items: BudgetItem[] } | undefined;
    for (const src of topo.sourcesUpstream.get(s.target!) ?? []) {
      for (const path of allPaths(topo, src, s.target!, 16)) {
        let age = 0;
        const items: BudgetItem[] = [];
        for (const id of path) {
          const n = peak.byId.get(id)!;
          if (n.kind === "batch") {
            const b = peak.batch.find((x) => x.id === id)!;
            if (scheduleOf(arch.byId.get(id)!)) {
              items.push({ component: id, label: label(id), kind: "batch", what: `waits up to one schedule period (${b.scheduleLabel})`, seconds: b.period, share: 0 });
              age += b.period;
            }
            items.push({ component: id, label: label(id), kind: "batch", what: "run time", seconds: b.duration, share: 0 });
            age += b.duration;
          } else if (n.kind !== "source") {
            const v = n.saturated ? Infinity : n.latencyP99;
            items.push({ component: id, label: label(id), kind: n.kind, what: n.saturated ? "saturated: falls further behind" : "p99 latency", seconds: v, share: 0 });
            age += v;
          }
          if (id === s.target) break;
        }
        if (!worst || age > worst.age) worst = { age, path, items };
      }
    }
    const items = worst?.items ?? [];
    const total = items.reduce((x, it) => x + (Number.isFinite(it.seconds) ? it.seconds : 0), 0) || 1;
    for (const it of items) it.share = Number.isFinite(it.seconds) ? it.seconds / total : 1;
    const top = items.filter((it) => Number.isFinite(it.seconds)).sort((a, b) => b.seconds - a.seconds)[0];
    return {
      slo: name,
      type: s.type,
      threshold: s.threshold,
      value: worst?.age ?? 0,
      pass: res.pass,
      path: worst?.path ?? [],
      items,
      summary: worst ? `Worst-case staleness ${Number.isFinite(worst.age) ? formatDuration(worst.age) : "unbounded"} against ${formatDuration(s.threshold)}.${top ? ` ${top.label} (${top.what}) accounts for ${formatPct(top.share)}.` : ""}` : "no path",
    };
  }
  if (s.type === "deadline") {
    // Critical path through the batch DAG: follow the parent that finishes last.
    const chain: string[] = [];
    let cur: string | undefined = s.target!;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      chain.unshift(cur);
      const parents = nearestBatchParents(arch, topo, cur);
      cur = parents.map((p) => peak.batch.find((b) => b.id === p)!).filter(Boolean).sort((a, b) => b.end - a.end)[0]?.id;
    }
    const items: BudgetItem[] = chain.map((id) => {
      const b = peak.batch.find((x) => x.id === id)!;
      return { component: id, label: label(id), kind: "batch", what: b.failureReason ? `fails: ${b.failureReason}` : `${b.scheduleLabel}`, seconds: b.duration, share: 0, start: b.start % 86400, end: b.end % 86400 };
    });
    const total = items.reduce((x, it) => x + it.seconds, 0) || 1;
    for (const it of items) it.share = it.seconds / total;
    const last = items[items.length - 1];
    const top = items.slice().sort((a, b) => b.seconds - a.seconds)[0];
    return {
      slo: name,
      type: s.type,
      threshold: s.threshold,
      value: res.value,
      pass: res.pass,
      path: chain,
      items,
      summary: last ? `Critical path ${chain.map(label).join(" → ")} finishes at ${formatTimeOfDay(last.end ?? 0)} (deadline ${formatTimeOfDay(s.threshold)}).${top ? ` Longest stage: ${top.label} (${formatDuration(top.seconds)}).` : ""}` : "not a batch job",
    };
  }
  return { slo: name, type: s.type, threshold: s.threshold, value: res.value, pass: res.pass, path: [], items: [], summary: res.detail };
}
