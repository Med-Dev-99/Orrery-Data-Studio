import { num } from "../catalog/common";
import type { Distribution, ResolvedArchitecture } from "../spec/types";
import { allPaths, buildTopology, descendants } from "../engine/graph";
import { distributionQuantile, withComponents } from "../engine/montecarlo";
import { formatDuration, formatMoney, formatNumber, formatPct } from "../units";
import { analyze } from "./analytic";

// ------------------------------------------------------------------ blast radius

export interface BlastRadius {
  component: string;
  outage: number;
  downstream: string[];
  affectedConsumers: Array<{ id: string; label: string; valuePerHour: number; impact: number }>;
  affectedSlos: string[];
  upstream: Array<{ id: string; label: string; absorbsFor: number; consequence: string }>;
  recordsAtRisk: number;
  backlogAfter: number;
  recoveryTime: number;
  businessImpact: number;
  summary: string;
}

/** What breaks, what buffers, what it costs, and how long recovery takes if a component goes down. */
export function blastRadius(arch: ResolvedArchitecture, id: string, outage = 3600, opts: { scenario?: string } = {}): BlastRadius {
  const c = arch.byId.get(id);
  if (!c) throw new Error(`Unknown component "${id}"`);
  const topo = buildTopology(arch);
  const avg = analyze(arch, { scenario: opts.scenario, load: "avg" });
  const down = [...descendants(topo, id)];
  const affectedIds = [id, ...down];
  const consumers = affectedIds
    .map((x) => arch.byId.get(x)!)
    .filter((x) => x.type.kind === "sink" || x.type.family === "serving" || (topo.outFlows.get(x.id) ?? []).length === 0)
    .map((x) => ({ id: x.id, label: x.label, valuePerHour: num(x.params, "valuePerHour", 0), impact: 0 }));
  const node = avg.byId.get(id)!;
  // Recovery: the backlog accumulated during the outage drains with spare capacity.
  const backlog = node.lambdaIn * outage;
  const spare = Number.isFinite(node.mu) ? node.mu - node.lambdaIn : Infinity;
  const recovery = backlog <= 0 ? 0 : spare > 0 ? backlog / spare : Infinity;
  for (const x of consumers) x.impact = (x.valuePerHour * (outage + (Number.isFinite(recovery) ? recovery : outage))) / 3600;
  const businessImpact = consumers.reduce((s, x) => s + x.impact, 0);

  const affectedSlos = arch.slos
    .filter((s) => {
      if (s.type === "latency") return allPaths(topo, s.from!, s.to!).some((p) => p.includes(id));
      if (s.target) return affectedIds.includes(s.target);
      return s.type === "data_loss";
    })
    .map((s) => s.name);

  // Upstream absorption: walk up until a durable log (safe until retention) or a source (buffer then loss).
  const upstream: BlastRadius["upstream"] = [];
  let recordsAtRisk = 0;
  const visit = (nodeId: string, absorbed: number, seen: Set<string>) => {
    for (const f of topo.inFlows.get(nodeId) ?? []) {
      if (seen.has(f.from)) continue;
      seen.add(f.from);
      const up = arch.byId.get(f.from)!;
      if (up.type.kind === "log") {
        const r = up.type.model.log!.retention(up.params);
        upstream.push({
          id: up.id,
          label: up.label,
          absorbsFor: r,
          consequence: outage > r ? `data older than ${formatDuration(r)} expires unread (loss)` : `buffers safely (${formatPct(outage / r)} of retention used)`,
        });
        if (outage > r) recordsAtRisk += (avg.byId.get(up.id)?.lambdaIn ?? 0) * (outage - r);
        continue;
      }
      if (up.type.kind === "source") {
        const sm = up.type.model.source!;
        const buf = absorbed + sm.bufferSeconds(up.params);
        upstream.push({ id: up.id, label: up.label, absorbsFor: buf, consequence: outage > buf ? `producers drop data after ${formatDuration(buf)}` : "producers buffer the outage" });
        if (outage > buf) recordsAtRisk += (avg.byId.get(up.id)?.lambdaOut ?? 0) * (outage - buf);
        continue;
      }
      if (up.type.kind === "batch") {
        upstream.push({ id: up.id, label: up.label, absorbsFor: Infinity, consequence: "next runs deliver late (data kept upstream)" });
        continue;
      }
      const buf = absorbed + num(up.params, "buffer", 30);
      upstream.push({ id: up.id, label: up.label, absorbsFor: buf, consequence: `fills its buffer in ${formatDuration(buf)}, then pushes back upstream` });
      visit(up.id, buf, seen);
    }
  };
  visit(id, 0, new Set([id]));
  const cur = arch.settings.currency;
  const summary = [
    `${c.label} down for ${formatDuration(outage)}: ${down.length} downstream component(s), ${consumers.length} consumer(s), ${affectedSlos.length} SLO(s) affected.`,
    recordsAtRisk > 0 ? `~${formatNumber(recordsAtRisk)} records lost upstream.` : "No data loss: upstream buffers absorb it.",
    Number.isFinite(recovery) ? `Backlog ${formatNumber(backlog)} drains in ${formatDuration(recovery)} after restart.` : "Not enough spare capacity to ever catch up at average load.",
    businessImpact > 0 ? `Estimated business impact ${formatMoney(businessImpact, cur)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { component: id, outage, downstream: down, affectedConsumers: consumers, affectedSlos, upstream, recordsAtRisk, backlogAfter: backlog, recoveryTime: recovery, businessImpact, summary };
}

// ------------------------------------------------------------------ capacity runway

export interface RunwayPoint {
  month: number;
  multiplier: number;
  maxRho: number;
  bottleneck?: string;
  monthlyCost: number;
  failingSlos: string[];
}

export interface RunwayResult {
  growth: number;
  points: RunwayPoint[];
  warnsAt?: number;
  breaksAt?: number;
  sloBreaksAt?: number;
  budgetBreaksAt?: number;
  summary: string;
}

/** Month-by-month growth projection: when does the design run out of headroom, SLOs or budget? */
export function runway(arch: ResolvedArchitecture, opts: { scenario?: string; growth?: number; months?: number } = {}): RunwayResult {
  const scenario = arch.scenarios.get(opts.scenario ?? "baseline")!;
  const growth = opts.growth ?? (scenario.growth || 0.05);
  const months = opts.months ?? scenario.months ?? 24;
  const points: RunwayPoint[] = [];
  let warnsAt: number | undefined;
  let breaksAt: number | undefined;
  let sloBreaksAt: number | undefined;
  let budgetBreaksAt: number | undefined;
  for (let m = 0; m <= months; m++) {
    const mult = Math.pow(1 + growth, m);
    const peak = analyze(arch, { scenario: opts.scenario, load: "peak", multiplier: mult });
    const avg = analyze(arch, { scenario: opts.scenario, load: "avg", multiplier: mult });
    const failing = peak.slos.filter((s) => !s.pass && s.type !== "cost").map((s) => s.name);
    const budget = arch.slos.find((s) => s.type === "cost");
    points.push({ month: m, multiplier: mult, maxRho: peak.maxRho, bottleneck: peak.bottleneck?.id, monthlyCost: avg.monthlyCost, failingSlos: failing });
    if (warnsAt === undefined && peak.maxRho >= arch.settings.headroom) warnsAt = m;
    if (breaksAt === undefined && peak.maxRho >= 1) breaksAt = m;
    if (sloBreaksAt === undefined && failing.length) sloBreaksAt = m;
    if (budgetBreaksAt === undefined && budget && avg.monthlyCost > budget.threshold) budgetBreaksAt = m;
  }
  const p = (m?: number) => (m === undefined ? `beyond ${months} months` : m === 0 ? "already now" : `in month ${m}`);
  const bn = breaksAt !== undefined ? points[breaksAt].bottleneck : points[points.length - 1].bottleneck;
  const summary = `At ${formatPct(growth)} monthly growth: headroom lost ${p(warnsAt)}, saturation ${p(breaksAt)}${bn ? ` (first bottleneck: ${bn})` : ""}, first SLO failure ${p(sloBreaksAt)}${arch.slos.some((s) => s.type === "cost") ? `, budget exceeded ${p(budgetBreaksAt)}` : ""}.`;
  return { growth, points, warnsAt, breaksAt, sloBreaksAt, budgetBreaksAt, summary };
}

// ------------------------------------------------------------------ sensitivity

export interface SensitivityItem {
  component: string;
  param: string;
  base: number;
  low: number;
  high: number;
  metricLow: number;
  metricHigh: number;
  swing: number;
}

export interface SensitivityResult {
  metric: string;
  base: number;
  items: SensitivityItem[];
  summary: string;
}

/**
 * One-at-a-time sensitivity (tornado chart) over every uncertain input at its p10/p90.
 * Source rates get a ±25% forecast uncertainty unless the spec gives one.
 */
export function sensitivity(arch: ResolvedArchitecture, opts: { scenario?: string; metric?: "cost" | "maxRho" | string } = {}): SensitivityResult {
  const metric = opts.metric ?? "cost";
  const evalMetric = (a: ResolvedArchitecture) => {
    if (metric === "cost") return analyze(a, { scenario: opts.scenario, load: "avg" }).monthlyCost;
    const peak = analyze(a, { scenario: opts.scenario, load: "peak" });
    if (metric === "maxRho") return peak.maxRho;
    const s = peak.slos.find((x) => x.name === metric);
    if (!s) throw new Error(`Unknown metric "${metric}" (use cost, maxRho or an SLO name)`);
    return s.value;
  };
  const base = evalMetric(arch);
  const items: SensitivityItem[] = [];
  for (const c of arch.components) {
    const dists: Record<string, Distribution> = { ...c.distributions };
    if (c.type.kind === "source" && !dists.rate && typeof c.params.rate === "number") dists.rate = { kind: "lognormal", median: c.params.rate, cv: 0.25 };
    if (c.type.kind === "source" && !dists.changesPerDay && typeof c.params.changesPerDay === "number") dists.changesPerDay = { kind: "lognormal", median: c.params.changesPerDay, cv: 0.25 };
    for (const [param, d] of Object.entries(dists)) {
      const lo = distributionQuantile(d, 0.1);
      const hi = distributionQuantile(d, 0.9);
      const at = (v: number) => evalMetric(withComponents(arch, arch.components.map((x) => (x.id === c.id ? { ...x, params: { ...x.params, [param]: v } } : x))));
      const mLo = at(lo);
      const mHi = at(hi);
      const swing = Math.abs((Number.isFinite(mHi) ? mHi : base * 10) - (Number.isFinite(mLo) ? mLo : base * 10));
      items.push({ component: c.id, param, base: c.params[param] as number, low: lo, high: hi, metricLow: mLo, metricHigh: mHi, swing });
    }
  }
  items.sort((a, b) => b.swing - a.swing);
  const top = items[0];
  const summary = top ? `${metric} is most sensitive to ${top.component}.${top.param} (p10→p90 moves it ${formatNumber(top.metricLow)} → ${formatNumber(top.metricHigh)}). Calibrate the top items first.` : "No uncertain parameters.";
  return { metric, base, items, summary };
}
