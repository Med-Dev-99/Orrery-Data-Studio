import { num, str } from "../catalog/common";
import { deliverySemantics, type DeliverySemantics, type WriteBehaviour } from "../catalog/delivery";
import { SECONDS_PER_MONTH } from "../catalog/prices";
import type { ResolvedArchitecture, ResolvedComponent, ResolvedFlow } from "../spec/types";
import { allPaths, buildTopology, type Topology } from "../engine/graph";
import { isSplit, outputFactors } from "../engine/flowrates";
import { gammaCdfMoments } from "../engine/queueing";
import { formatDuration, formatNumber } from "../units";
import { analyze, type AnalyticResult } from "./analytic";

/**
 * Delivery guarantees: for every place data lands (stores, logs, notifications, apps), whether each record arrives
 * exactly once, at least once (duplicates), at most once (loss) or neither, where duplicates come from, how many to
 * expect per month, where they are absorbed (idempotent writes) and whether per-key order survives the path.
 *
 * Duplicates are created by at-least-once re-delivery (checkpoint replays after restarts, whole-batch retries,
 * caller retries after timeouts, broker redelivery) and flow downstream until a component that dedupes (an upsert
 * on a key) absorbs them. Estimates use average load and a restart rate (mtbf when set, otherwise a weekly deploy).
 */

export type Guarantee = "exactly_once" | "effectively_once" | "at_least_once" | "at_most_once" | "best_effort";

export const GUARANTEE_LABELS: Record<Guarantee, string> = {
  exactly_once: "exactly-once",
  effectively_once: "effectively-once",
  at_least_once: "at-least-once",
  at_most_once: "at-most-once",
  best_effort: "best effort",
};

export interface DuplicateOrigin {
  component: string;
  label: string;
  reason: string;
  /** Duplicate records per month arriving at the destination from this origin (undefined: occasional, not quantified). */
  perMonth?: number;
}

export interface LossRisk {
  component: string;
  label: string;
  /** by_design / overload risks happen in normal operation; outage and retention risks need a failure. */
  kind: "by_design" | "overload" | "outage" | "retention";
  reason: string;
  perMonth?: number;
}

export interface OrderingCheck {
  /** Per-key order matters: a CDC source feeds this destination. */
  required: boolean;
  preserved: boolean;
  brokenAt?: string;
  reason?: string;
  /** Out-of-order updates can overwrite newer values (last-write-wins store). */
  staleOverwrite: boolean;
}

export interface DestinationGuarantee {
  id: string;
  label: string;
  writes: WriteBehaviour;
  dedupes: boolean;
  guarantee: Guarantee;
  /** Duplicate records per month that reach it (before it dedupes). */
  duplicatesPerMonth: number;
  /** Duplicate records per month that persist or are acted on (0 when it dedupes). */
  visibleDuplicatesPerMonth: number;
  /** Duplicates also arrive occasionally from origins without a predictable rate. */
  occasional: boolean;
  origins: DuplicateOrigin[];
  /** Origins whose duplicates were absorbed upstream, by component. */
  absorbedUpstream: Array<{ by: string; perMonth: number }>;
  loss: LossRisk[];
  ordering: OrderingCheck;
  sideEffect: boolean;
  advice: string[];
  /** Processor that could commit transactionally into this destination (exactly-once fix). */
  transactionalFix?: string;
}

export interface GuaranteeReport {
  destinations: DestinationGuarantee[];
  counts: Record<Guarantee, number>;
  restartsPerMonth: number;
  assumptions: string[];
  summary: string;
}

export interface GuaranteeOptions {
  scenario?: string;
  /** Restarts per month for components without an mtbf (deploys, upgrades, rescheduling). Default 4. */
  restartsPerMonth?: number;
  avg?: AnalyticResult;
  peak?: AnalyticResult;
}

interface Origin {
  id: string;
  reason: string;
  /** Duplicates per month emitted on each out flow. */
  perFlow: Map<string, number>;
  occasional: boolean;
}

export function guarantees(arch: ResolvedArchitecture, opts: GuaranteeOptions = {}): GuaranteeReport {
  const topo = buildTopology(arch);
  const avg = opts.avg ?? analyze(arch, { scenario: opts.scenario, load: "avg" });
  const peak = opts.peak ?? analyze(arch, { scenario: opts.scenario, load: "peak" });
  const restartsDefault = opts.restartsPerMonth ?? 4;
  const sem = new Map<string, DeliverySemantics>();
  for (const c of arch.components) sem.set(c.id, deliverySemantics(c.typeId, c.params));
  const dedupes = (c: ResolvedComponent) => {
    const s = sem.get(c.id)!;
    if (c.type.kind === "batch" && c.typeId !== "ingest.elt") return str(c.params, "writes", "auto") === "idempotent";
    return s.writes === "idempotent";
  };
  const restarts = (c: ResolvedComponent) => {
    const mtbf = num(c.params, "mtbf", 0);
    return mtbf > 0 ? SECONDS_PER_MONTH / mtbf : restartsDefault;
  };

  // ---- where duplicates are created
  const origins: Origin[] = [];
  for (const c of arch.components) {
    const k = c.type.kind;
    if (k === "pool") continue;
    const s = sem.get(c.id)!;
    const n = avg.byId.get(c.id);
    const lambda = n?.lambdaIn ?? 0;
    const f = k === "log" || k === "source" ? { selectivity: 1, errorRate: 0 } : outputFactors(c);
    const gain = f.selectivity * (1 - f.errorRate);
    const outs = (topo.outFlows.get(c.id) ?? []).filter((fl) => fl.port === "out");
    const reasons: string[] = [];
    let dupOut = 0;
    // Replays after restarts.
    if (s.replaySeconds && s.replaySeconds > 0 && lambda > 0) {
      const perRestart = lambda * s.replaySeconds;
      dupOut += perRestart * restarts(c) * gain;
      reasons.push(`${s.replayReason ?? "re-processes input after a restart"}: ~${formatNumber(perRestart)} records per restart × ${formatNumber(restarts(c))} restarts/month`);
    }
    // Continuous re-delivery (whole-batch retries).
    if (s.duplicateRate && s.duplicateRate > 0 && lambda > 0) {
      dupOut += lambda * s.duplicateRate * SECONDS_PER_MONTH * gain;
      reasons.push(s.replayReason ?? "retries re-deliver records");
    }
    // Caller retries after timeouts: the first attempt may have succeeded.
    const timeout = num(c.params, "timeout", 0);
    if (timeout > 0 && num(c.params, "retries", 0) > 0 && n && lambda > 0 && Number.isFinite(n.latencyMean) && n.latencyMean > 0) {
      const pTimeout = 1 - gammaCdfMoments(timeout, n.latencyMean, n.latencyVar);
      if (pTimeout > 1e-9) {
        dupOut += lambda * pTimeout * SECONDS_PER_MONTH * gain;
        reasons.push(`${(pTimeout * 100).toPrecision(2)}% of calls exceed the ${formatDuration(timeout)} timeout and are retried although they may have succeeded`);
      }
    }
    // Batch retries on append targets: a failed run that already wrote part of its output is re-run.
    // (dbt runs on warehouse transactions: a failed run commits nothing.)
    if (k === "batch" && s.writes === "append" && c.typeId !== "batch.dbt_model" && num(c.params, "retries", 0) > 0 && num(c.params, "failureRate", 0) > 0) {
      const b = avg.batch.find((x) => x.id === c.id);
      if (b) {
        const runs = SECONDS_PER_MONTH / Math.max(60, b.period);
        const perRun = b.inputRecords * f.selectivity;
        dupOut += runs * num(c.params, "failureRate", 0) * perRun * 0.5;
        reasons.push(`retried runs re-append output (failure rate ${(num(c.params, "failureRate", 0) * 100).toPrecision(2)}%, half a run written on average)`);
      }
    }
    const occasional = !!s.occasionalDuplicates && (k === "source" ? true : lambda > 0);
    if (dupOut <= 0 && !occasional) continue;
    const perFlow = new Map<string, number>();
    const split = isSplit(outs);
    const wsum = outs.reduce((x, fl) => x + fl.weight, 0) || 1;
    for (const fl of outs) {
      const to = arch.byId.get(fl.to)!;
      // Exactly-once output: transactional commits into receivers that support them re-emit nothing.
      if (s.transactionalOutput && sem.get(to.id)!.writes === "transactional") continue;
      perFlow.set(fl.id, dupOut * (split ? fl.weight / wsum : 1) * fl.fraction);
    }
    origins.push({ id: c.id, reason: [...reasons, ...(occasional ? [s.occasionalDuplicates!] : [])].join("; "), perFlow, occasional });
  }

  // ---- propagate each origin's duplicates downstream until something dedupes them
  const arriving = new Map<string, Map<string, { perMonth: number; occasional: boolean }>>();
  const absorbed = new Map<string, Map<string, number>>();
  const note = (map: Map<string, Map<string, { perMonth: number; occasional: boolean }>>, at: string, origin: string, v: number, occ: boolean) => {
    const m = map.get(at) ?? new Map();
    const cur = m.get(origin) ?? { perMonth: 0, occasional: false };
    m.set(origin, { perMonth: cur.perMonth + v, occasional: cur.occasional || occ });
    map.set(at, m);
  };
  for (const o of origins) {
    const amount = new Map<string, number>();
    const occ = new Set<string>();
    const reached = new Set<string>();
    for (const [fid, v] of o.perFlow) {
      const fl = arch.flows.find((x) => x.id === fid)!;
      amount.set(fl.to, (amount.get(fl.to) ?? 0) + v);
      reached.add(fl.to);
      if (o.occasional) occ.add(fl.to);
    }
    // A source's or log's own occasional duplicates are visible in the log itself.
    const self = arch.byId.get(o.id)!;
    if (o.occasional && self.type.kind === "log") {
      note(arriving, o.id, o.id, 0, true);
    }
    const start = topo.order.indexOf(o.id);
    for (let i = start + 1; i < topo.order.length; i++) {
      const id = topo.order[i];
      if (!reached.has(id)) continue;
      const c = arch.byId.get(id)!;
      const v = amount.get(id) ?? 0;
      note(arriving, id, o.id, v, occ.has(id));
      if (dedupes(c)) {
        const m = absorbed.get(id) ?? new Map<string, number>();
        m.set(o.id, (m.get(o.id) ?? 0) + v);
        absorbed.set(id, m);
        continue;
      }
      const outs = (topo.outFlows.get(id) ?? []).filter((fl) => fl.port === "out");
      const f = c.type.kind === "log" || c.type.kind === "source" ? { selectivity: 1, errorRate: 0 } : outputFactors(c);
      const g = f.selectivity * (1 - f.errorRate);
      const split = isSplit(outs);
      const wsum = outs.reduce((x, fl) => x + fl.weight, 0) || 1;
      for (const fl of outs) {
        amount.set(fl.to, (amount.get(fl.to) ?? 0) + v * g * (split ? fl.weight / wsum : 1) * fl.fraction);
        reached.add(fl.to);
        if (occ.has(id)) occ.add(fl.to);
      }
    }
  }

  // ---- loss risks per component (inherited by everything downstream)
  const lossAt = new Map<string, LossRisk[]>();
  for (const c of arch.components) {
    const k = c.type.kind;
    if (k === "pool") continue;
    const risks: LossRisk[] = [];
    const n = avg.byId.get(c.id);
    const pk = peak.byId.get(c.id);
    const errRate = num(c.params, "errorRate", 0);
    const hasErrPort = (topo.outFlows.get(c.id) ?? []).some((fl) => fl.port === "errors");
    if (errRate > 0 && c.type.ports.includes("errors") && !hasErrPort && n && n.lambdaIn > 0) {
      risks.push({ component: c.id, label: c.label, kind: "by_design", reason: `drops the ${(errRate * 100).toPrecision(2)}% of records that fail (no dead-letter route)`, perMonth: n.lambdaIn * errRate * SECONDS_PER_MONTH });
    }
    // Synchronous front doors (proxies, CDNs, API gateways) reject requests the caller can retry: not silent loss.
    const frontDoor = c.type.family === "network" || c.typeId === "ingest.gateway";
    if ((k === "server" || k === "sink") && str(c.params, "onFull", "backpressure") === "drop") {
      if (frontDoor) risks.push({ component: c.id, label: c.label, kind: pk && pk.rho >= 1 ? "overload" : "outage", reason: pk && pk.rho >= 1 ? "rejects requests at peak (callers get errors and must retry)" : "rejects requests when overloaded (callers get errors and must retry)" });
      else risks.push({ component: c.id, label: c.label, kind: pk && pk.rho >= 1 ? "overload" : "by_design", reason: pk && pk.rho >= 1 ? "drops overflow and is saturated at peak" : "drops overflow when its buffer fills (onFull: drop)" });
    } else if (pk && pk.rho >= 1 && (k === "server" || k === "sink" || k === "log")) {
      risks.push({ component: c.id, label: c.label, kind: "overload", reason: "saturated at peak: backlogs grow until producer buffers or retention run out" });
    }
    if (k === "log") {
      const r = c.type.model.log!.retention(c.params);
      if (Number.isFinite(r) && r < 24 * 3600) risks.push({ component: c.id, label: c.label, kind: "retention", reason: `a consumer down for more than ${formatDuration(r)} loses unread data (retention)` });
    }
    if (k === "source" && c.type.model.source!.mode(c.params) === "push") {
      const buf = c.type.model.source!.bufferSeconds(c.params);
      if (Number.isFinite(buf)) risks.push({ component: c.id, label: c.label, kind: "outage", reason: `producers drop events when the next hop is unavailable for more than ${formatDuration(buf)} (client buffer)` });
    }
    if (risks.length) lossAt.set(c.id, risks);
  }

  // ---- destinations
  const cdcSources = arch.components.filter((c) => c.typeId === "source.cdc").map((c) => c.id);
  const destinations: DestinationGuarantee[] = [];
  for (const c of arch.components) {
    const k = c.type.kind;
    if (k === "pool" || k === "source") continue;
    const s = sem.get(c.id)!;
    const terminal = (topo.outFlows.get(c.id) ?? []).filter((fl) => fl.port === "out").length === 0;
    if (s.writes === "pass" && !terminal) continue;
    if ((topo.inFlows.get(c.id) ?? []).length === 0) continue;
    if (c.type.family === "ops" || c.type.family === "hosting" || c.type.family === "network") continue;
    const arr = arriving.get(c.id) ?? new Map();
    const originsHere: DuplicateOrigin[] = [...arr.entries()].map(([oid, v]) => ({ component: oid, label: arch.byId.get(oid)!.label, reason: origins.find((o) => o.id === oid)?.reason ?? "", perMonth: v.perMonth > 0 ? v.perMonth : undefined }));
    const dupTotal = [...arr.values()].reduce((x, v) => x + v.perMonth, 0);
    const occasional = [...arr.values()].some((v) => v.occasional);
    const ded = dedupes(c);
    // Upstream absorption: duplicates deduped by an ancestor.
    const anc = ancestorsOf(topo, c.id);
    const absorbedUpstream: DestinationGuarantee["absorbedUpstream"] = [];
    for (const a of anc) {
      const m = absorbed.get(a);
      if (m) absorbedUpstream.push({ by: a, perMonth: [...m.values()].reduce((x, v) => x + v, 0) });
    }
    const loss: LossRisk[] = [];
    for (const a of [...anc, c.id]) loss.push(...(lossAt.get(a) ?? []));
    const ordering = orderingCheck(arch, topo, sem, c, cdcSources, dedupes);
    const sideEffect = s.writes === "side_effect";
    const visible = ded ? 0 : dupTotal;
    const hasDup = !ded && (dupTotal > 0 || occasional);
    const lossy = loss.some((l) => l.kind === "by_design" || l.kind === "overload");
    const guarantee: Guarantee = hasDup && lossy ? "best_effort" : lossy ? "at_most_once" : hasDup ? "at_least_once" : dupTotal > 0 || occasional || absorbedUpstream.length ? "effectively_once" : "exactly_once";
    const advice: string[] = [];
    let transactionalFix: string | undefined;
    if (hasDup && (visible >= 1 || sideEffect)) {
      const txWriter = originsHere.map((o) => arch.byId.get(o.component)!).find((o) => {
        const os = sem.get(o.id)!;
        return (o.typeId === "compute.flink" || o.typeId === "compute.spark_streaming") && !os.transactionalOutput && s.writes === "transactional";
      });
      if (txWriter) {
        transactionalFix = txWriter.id;
        advice.push(`Commit ${txWriter.label}'s output transactionally (outputGuarantee: exactly_once): ${c.label} accepts transactions, so restarts would re-emit nothing.`);
      }
      if (sideEffect) advice.push(`Send a deduplication / idempotency key (e.g. the event id) with every ${c.label} call so repeats collapse, or dedupe by key in the processor before it.`);
      else if (!txWriter)
        advice.push(
          c.type.kind === "log"
            ? `Readers of ${c.label} must dedupe by key, or the writer must commit transactionally.`
            : c.type.kind === "batch"
              ? `Deduplicate in ${c.label} (e.g. QUALIFY ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY ts) = 1) before aggregating.`
              : `Upsert on a business key (writes: idempotent), or MERGE / ReplacingMergeTree, so repeated records do not double count.`,
        );
    }
    if (ordering.staleOverwrite) advice.push(`Keep per-key order up to ${c.label} (partition by key, FIFO queues) or apply changes conditionally on the source version/LSN so an older update cannot overwrite a newer one.`);
    if (loss.some((l) => l.kind === "by_design" && /dead-letter/.test(l.reason))) advice.push("Route failed records to a dead-letter queue instead of dropping them.");
    destinations.push({
      id: c.id,
      label: c.label,
      writes: s.writes,
      dedupes: ded,
      guarantee,
      duplicatesPerMonth: dupTotal,
      visibleDuplicatesPerMonth: visible,
      occasional,
      origins: originsHere.sort((a, b) => (b.perMonth ?? 0) - (a.perMonth ?? 0)),
      absorbedUpstream,
      loss,
      ordering,
      sideEffect,
      advice,
      transactionalFix,
    });
  }
  const counts: Record<Guarantee, number> = { exactly_once: 0, effectively_once: 0, at_least_once: 0, at_most_once: 0, best_effort: 0 };
  for (const d of destinations) counts[d.guarantee]++;
  const worstSide = destinations.filter((d) => d.sideEffect && d.visibleDuplicatesPerMonth > 0).sort((a, b) => b.visibleDuplicatesPerMonth - a.visibleDuplicatesPerMonth)[0];
  const stale = destinations.filter((d) => d.ordering.staleOverwrite);
  const parts = [`${destinations.length} destinations: ${Object.entries(counts).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${GUARANTEE_LABELS[k as Guarantee]}`).join(", ")}.`];
  if (worstSide) parts.push(`${worstSide.label} acts on ~${formatNumber(worstSide.visibleDuplicatesPerMonth)} duplicate records a month.`);
  if (stale.length) parts.push(`Per-key order from CDC is lost before ${stale.map((d) => d.label).join(", ")}: older updates can overwrite newer rows.`);
  return {
    destinations,
    counts,
    restartsPerMonth: restartsDefault,
    assumptions: [
      `Components without an mtbf restart ${restartsDefault}× a month (deploys, upgrades, rescheduling); each restart replays what the component processed since its last checkpoint/offset commit.`,
      "Rates are average-load rates; duplicates that fan out are counted on every path.",
      "Write behaviour is the product default unless the component sets `writes` (idempotent, append, side_effect).",
    ],
    summary: parts.join(" "),
  };
}

function ancestorsOf(topo: Topology, id: string): string[] {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const n = stack.pop()!;
    for (const f of topo.inFlows.get(n) ?? []) {
      if (!out.has(f.from)) {
        out.add(f.from);
        stack.push(f.from);
      }
    }
  }
  return [...out];
}

function orderingCheck(arch: ResolvedArchitecture, topo: Topology, sem: Map<string, DeliverySemantics>, c: ResolvedComponent, cdcSources: string[], dedupes: (c: ResolvedComponent) => boolean): OrderingCheck {
  const s = sem.get(c.id)!;
  const upstream = topo.sourcesUpstream.get(c.id) ?? [];
  // Order matters for change streams until something materialises state by key (a merge/upsert or a batch job
  // reading snapshots); after that, readers see consistent tables.
  let required = false;
  let broken: { hop: string; reason: string } | undefined;
  if (c.type.kind !== "batch") {
    for (const src of cdcSources.filter((x) => upstream.includes(x))) {
      for (const p of allPaths(topo, src, c.id, 16)) {
        let br: { hop: string; reason: string } | undefined;
        let materialised = false;
        for (const hop of p.slice(1, -1)) {
          const hc = arch.byId.get(hop)!;
          if (dedupes(hc) || hc.type.kind === "batch") {
            materialised = true;
            break;
          }
          const hs = sem.get(hop)!;
          if (!br && hs.ordering === "none") br = { hop, reason: `${hc.label}: ${hs.orderingNote ?? "does not preserve per-key order"}` };
        }
        if (materialised) continue;
        required = true;
        if (br && !broken) broken = br;
      }
    }
  }
  if (broken) return { required, preserved: false, brokenAt: broken.hop, reason: broken.reason, staleOverwrite: !!s.lastWriteWins };
  if (required) return { required, preserved: true, staleOverwrite: false };
  // Informational: does per-key order from any source survive?
  for (const src of upstream) {
    for (const p of allPaths(topo, src, c.id, 8)) {
      for (const hop of p.slice(1, -1)) {
        const hs = sem.get(hop)!;
        if (hs.ordering === "none") return { required: false, preserved: false, brokenAt: hop, reason: `${arch.byId.get(hop)!.label}: ${hs.orderingNote ?? "does not preserve per-key order"}`, staleOverwrite: false };
      }
    }
  }
  return { required: false, preserved: true, staleOverwrite: false };
}

/** Flows into a component (used by the UI to highlight duplicate paths). */
export function duplicateFlows(arch: ResolvedArchitecture, report: GuaranteeReport): ResolvedFlow[] {
  const bad = new Set(report.destinations.filter((d) => d.visibleDuplicatesPerMonth > 0 || (d.occasional && !d.dedupes)).flatMap((d) => d.origins.map((o) => o.component)));
  return arch.flows.filter((f) => bad.has(f.from));
}
