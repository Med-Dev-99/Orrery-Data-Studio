import { num } from "../catalog/common";
import { SECONDS_PER_MONTH } from "../catalog/prices";
import type { ResolvedArchitecture, ResolvedComponent } from "../spec/types";
import { buildTopology, descendants } from "../engine/graph";
import { withComponents } from "../engine/montecarlo";
import { formatDuration, formatMoney, formatNumber, formatPct } from "../units";
import { analyze, type AnalyticResult } from "./analytic";
import { capacityKnob } from "./review";

/**
 * Backfill / replay planner: re-processing history (a new consumer, a bug fix, a schema change) through a live
 * pipeline. Replayed records are injected on top of live traffic out of the component they are read from; the
 * planner finds the fastest rate that keeps every affected component under the headroom target and every passing
 * SLO passing, how long the backfill takes at that rate, what it costs (usage-billed and autoscaled components pay
 * for the extra work; provisioned ones do not), the bottleneck, and what doubling the bottleneck would buy.
 */

export interface BackfillOptions {
  scenario?: string;
  /** Component the history is read from (a topic, a table, a bucket, a source that re-sends). */
  from: string;
  /** Re-process only through this consumer of `from` (one consumer group / job). */
  via?: string;
  /** Seconds of history to re-process, at today's average rate. */
  history?: number;
  /** Records to re-process (instead of `history`). */
  records?: number;
  /** Fixed replay rate in records/s (default: the fastest safe rate). */
  rate?: number;
  /** Utilisation to stay under (default settings.headroom). */
  headroom?: number;
}

export interface BackfillRate {
  /** Records/s of replay. */
  rate: number;
  duration: number;
  /** Component that limits the rate. */
  limitedBy?: string;
  reason?: string;
}

export interface BackfillPlan {
  from: string;
  via?: string;
  records: number;
  bytes: number;
  history?: number;
  affected: string[];
  /** Fastest rate that stays safe at today's peak (run it any time). */
  safe: BackfillRate;
  /** Fastest safe rate at average load (an off-peak window). */
  offPeak: BackfillRate;
  /** Rate at which the bottleneck saturates (live SLOs at risk). */
  max: BackfillRate;
  /** Rate used for cost and impact (opts.rate or the safe rate, else the off-peak rate). */
  chosen: BackfillRate;
  /** One-off cost of the backfill at the chosen rate. */
  cost: number;
  costByComponent: Array<{ component: string; label: string; cost: number }>;
  /** Live load the chosen rate is planned against (peak: any time; avg: an off-peak window). */
  chosenLoad: "peak" | "avg";
  /** Live SLOs during the backfill at the chosen rate and load. */
  sloImpact: Array<{ slo: string; before: number; during: number; pass: boolean; unit: string }>;
  /** Utilisation of affected components at the chosen rate (peak live load). */
  utilisation: Array<{ component: string; label: string; before: number; during: number }>;
  boost?: { component: string; knob: string; from: number; to: number; rate: number; duration: number; cost: number };
  warnings: string[];
  currency: string;
  summary: string;
}

type Inject = NonNullable<Parameters<typeof analyze>[1]>["inject"];

export function planBackfill(arch: ResolvedArchitecture, opts: BackfillOptions): BackfillPlan {
  const from = arch.byId.get(opts.from);
  if (!from) throw new Error(`Unknown component "${opts.from}"`);
  if (from.type.kind === "pool") throw new Error(`${opts.from} is a shared resource, not a data component: replay out of a topic, table, bucket or source`);
  const topo = buildTopology(arch);
  const outs = (topo.outFlows.get(from.id) ?? []).filter((f) => f.port === "out");
  if (!outs.length) throw new Error(`${opts.from} has no consumers to replay into`);
  if (opts.via && !outs.some((f) => f.to === opts.via)) throw new Error(`${opts.via} does not read from ${opts.from} (consumers: ${outs.map((f) => f.to).join(", ")})`);
  const headroom = opts.headroom ?? arch.settings.headroom;
  const base = { peak: analyze(arch, { scenario: opts.scenario, load: "peak" }), avg: analyze(arch, { scenario: opts.scenario, load: "avg" }) };
  const outRec = base.avg.rates.outRecords.get(from.id) ?? 0;
  const outBytes = base.avg.rates.outBytes.get(from.id) ?? 0;
  const recordSize = outRec > 0 ? outBytes / outRec : from.type.model.source?.recordSize(from.params) ?? 1000;
  const records = opts.records ?? (opts.history ?? 0) * outRec;
  if (!(records > 0)) throw new Error("Nothing to replay: give history (e.g. 30d) or records");
  const affected = opts.via ? [opts.via, ...descendants(topo, opts.via)] : [...descendants(topo, from.id)];
  const affectedSet = new Set(affected);
  const warnings: string[] = [];
  if (from.type.kind === "log" && opts.history) {
    const ret = from.type.model.log!.retention(from.params);
    if (Number.isFinite(ret) && opts.history > ret) warnings.push(`${from.label} keeps only ${formatDuration(ret)}: older history must be replayed from an archive (a lakehouse or bucket downstream), not from ${from.label}.`);
  }

  const inject = (r: number): Inject => ({ [from.id]: { records: r, bytes: r * recordSize, only: opts.via } });
  const passingPeak = new Set(base.peak.slos.filter((s) => s.pass && s.type !== "cost" && s.type !== "availability").map((s) => s.name));
  const passingAvg = new Set(base.avg.slos.filter((s) => s.pass && s.type !== "cost" && s.type !== "availability").map((s) => s.name));

  const worst = (r: AnalyticResult) => {
    let w: { id: string; rho: number } | undefined;
    for (const id of affectedSet) {
      const n = r.byId.get(id);
      if (!n || n.kind === "pool" || n.kind === "source") continue;
      const rho = Math.max(n.rho, n.rhoEffective);
      if (!w || rho > w.rho) w = { id, rho };
    }
    return w;
  };
  const search = (a: ResolvedArchitecture, load: "peak" | "avg", limit: number, keepSlos?: Set<string>): BackfillRate => {
    const ok = (r: number) => {
      const res = analyze(a, { scenario: opts.scenario, load, inject: inject(r) });
      const w = worst(res);
      if (w && w.rho > limit) return { ok: false, by: w.id, reason: `faster pushes ${a.byId.get(w.id)!.label} past ${formatPct(limit)}` };
      if (keepSlos) {
        const bad = res.slos.find((s) => keepSlos.has(s.name) && !s.pass);
        if (bad) return { ok: false, by: undefined, reason: `faster breaks SLO ${bad.name}` };
      }
      return { ok: true };
    };
    let lo = 0;
    let hi = Math.max(1, outRec * 0.05);
    let fail: { by?: string; reason?: string } = {};
    let guard = 0;
    while (guard++ < 60) {
      const t = ok(hi);
      if (!t.ok) {
        fail = t;
        break;
      }
      lo = hi;
      hi *= 2;
      if (hi > 1e12) return { rate: Infinity, duration: 0 };
    }
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      const t = ok(mid);
      if (t.ok) lo = mid;
      else {
        hi = mid;
        fail = t;
      }
      if (hi - lo < Math.max(1e-3, lo * 0.005)) break;
    }
    return { rate: lo, duration: lo > 0 ? records / lo : Infinity, limitedBy: fail.by, reason: fail.reason };
  };

  const safe = search(arch, "peak", headroom, passingPeak);
  const offPeak = search(arch, "avg", headroom, passingAvg);
  const max = search(arch, "peak", 0.999);
  const chosenRate = opts.rate ?? (safe.rate > 0 ? safe.rate : offPeak.rate);
  const chosen: BackfillRate = opts.rate ? { rate: opts.rate, duration: records / opts.rate } : safe.rate > 0 ? safe : offPeak;
  // Impact is judged at the live load the chosen rate was planned for (an off-peak window runs at average load).
  const chosenLoad: "peak" | "avg" = opts.rate || safe.rate > 0 ? "peak" : "avg";
  const baseAt = base[chosenLoad];

  const costOf = (a: ResolvedArchitecture, r: number, dur: number) => {
    const before = analyze(a, { scenario: opts.scenario, load: "avg" });
    const during = analyze(a, { scenario: opts.scenario, load: "avg", inject: inject(r) });
    const byComponent = a.components
      .map((c) => ({ component: c.id, label: c.label, cost: ((during.costByComponent[c.id] ?? 0) - (before.costByComponent[c.id] ?? 0)) * (dur / SECONDS_PER_MONTH) }))
      .filter((x) => Math.abs(x.cost) > 1e-6)
      .sort((x, y) => y.cost - x.cost);
    return { total: byComponent.reduce((s, x) => s + x.cost, 0), byComponent };
  };
  const dur = chosenRate > 0 ? records / chosenRate : Infinity;
  const cost = chosenRate > 0 && Number.isFinite(dur) ? costOf(arch, chosenRate, dur) : { total: 0, byComponent: [] };
  const during = chosenRate > 0 ? analyze(arch, { scenario: opts.scenario, load: chosenLoad, inject: inject(chosenRate) }) : baseAt;
  const sloImpact = baseAt.slos
    .filter((s) => s.type !== "cost" && s.type !== "availability")
    .map((s) => {
      const d = during.slos.find((x) => x.name === s.name)!;
      return { slo: s.name, before: s.value, during: d.value, pass: d.pass, unit: s.unit };
    });
  const utilisation = affected
    .map((id) => arch.byId.get(id)!)
    .filter((c) => c.type.kind !== "pool")
    .map((c) => ({ component: c.id, label: c.label, before: baseAt.byId.get(c.id)!.rho, during: during.byId.get(c.id)!.rho }))
    .sort((a, b) => b.during - a.during);

  // What doubling the bottleneck's capacity knob during the backfill buys.
  let boost: BackfillPlan["boost"];
  const bn = safe.limitedBy ?? offPeak.limitedBy;
  const bc = bn ? arch.byId.get(bn) : undefined;
  const knob = bc ? capacityKnob(bc) : undefined;
  if (bc && knob && !opts.rate) {
    const cur = num(bc.params, knob.key, 0);
    const to = Math.min(knob.tunable?.max ?? cur * 2, cur * 2);
    if (cur > 0 && to > cur) {
      const boosted = withComponents(arch, arch.components.map((c): ResolvedComponent => (c.id === bc.id ? { ...c, params: { ...c.params, [knob.key]: to } } : c)));
      const r = safe.rate > 0 ? search(boosted, "peak", headroom, passingPeak) : search(boosted, "avg", headroom, passingAvg);
      if (r.rate > chosenRate * 1.05 && Number.isFinite(r.rate)) {
        const d = records / r.rate;
        // Extra provisioned capacity is paid for the duration of the backfill on top of the usage.
        const c = costOf(boosted, r.rate, d).total + (analyze(boosted, { scenario: opts.scenario, load: "avg" }).monthlyCost - base.avg.monthlyCost) * (d / SECONDS_PER_MONTH);
        boost = { component: bc.id, knob: knob.key, from: cur, to, rate: r.rate, duration: d, cost: c };
      }
    }
  }

  const cur = arch.settings.currency;
  const label = (id?: string) => (id ? arch.byId.get(id)?.label ?? id : "");
  const parts: string[] = [];
  parts.push(`Re-processing ${formatNumber(records)} records (${formatNumber((records * recordSize) / 1e9)} GB) out of ${from.label}${opts.via ? ` through ${label(opts.via)}` : ""}.`);
  if (safe.rate > 0 && Number.isFinite(safe.rate)) parts.push(`Safe at any time at ${formatNumber(safe.rate)} records/s: ${formatDuration(safe.duration)}${safe.limitedBy ? ` (limited by ${label(safe.limitedBy)})` : safe.reason ? ` (${safe.reason})` : ""}.`);
  else if (offPeak.rate > 0) parts.push(`No headroom at peak${safe.limitedBy ? ` (${label(safe.limitedBy)} is already near its limit)` : ""}; off-peak it can run at ${formatNumber(offPeak.rate)} records/s (${formatDuration(offPeak.duration)}).`);
  else parts.push("No spare capacity even off-peak: scale the bottleneck first.");
  if (cost.total > 0) parts.push(`Costs ≈ ${formatMoney(cost.total, cur)} one-off${cost.byComponent[0] ? `, mostly ${cost.byComponent[0].label}` : ""}.`);
  if (boost) parts.push(`Doubling ${label(boost.component)}.${boost.knob} (${boost.from} → ${boost.to}) cuts it to ${formatDuration(boost.duration)} for ≈ ${formatMoney(boost.cost, cur)}.`);
  if (Number.isFinite(max.rate) && max.rate > 0) parts.push(`Above ${formatNumber(max.rate)} records/s ${label(max.limitedBy) || "the pipeline"} saturates and live traffic falls behind.`);
  return {
    from: from.id,
    via: opts.via,
    records,
    bytes: records * recordSize,
    history: opts.history,
    affected,
    safe,
    offPeak,
    max,
    chosen: { ...chosen, rate: chosenRate, duration: dur },
    chosenLoad,
    cost: cost.total,
    costByComponent: cost.byComponent,
    sloImpact,
    utilisation,
    boost,
    warnings,
    currency: cur,
    summary: [...warnings, ...parts].join(" "),
  };
}
