import { num, str } from "../catalog/common";
import type { ResolvedArchitecture, ResolvedComponent, ResolvedFlow } from "../spec/types";
import type { Topology } from "./graph";

export interface RateMap {
  /** records/s arriving at each component */
  inRecords: Map<string, number>;
  inBytes: Map<string, number>;
  /** records/s leaving each component on its main port (before fan-out fractions) */
  outRecords: Map<string, number>;
  outBytes: Map<string, number>;
  /** records/s served (≤ in when capacity limited) */
  served: Map<string, number>;
  /** records/s and bytes/s on each flow */
  edges: Map<string, { records: number; bytes: number }>;
}

export function outputFactors(c: ResolvedComponent): { selectivity: number; sizeFactor: number; errorRate: number } {
  if (c.type.kind === "batch" && c.type.type === "batch.dbt_model") {
    const mat = str(c.params, "materialization", "table");
    if (mat === "view" || mat === "ephemeral") return { selectivity: 1, sizeFactor: 1, errorRate: 0 };
  }
  return {
    selectivity: num(c.params, "selectivity", 1),
    sizeFactor: num(c.params, "sizeFactor", 1),
    errorRate: num(c.params, "errorRate", 0),
  };
}

/** Whether outgoing main flows split by weight (load balancing) rather than broadcast copies. */
export function isSplit(flows: ResolvedFlow[]): boolean {
  return flows.length > 1 && flows.some((f) => f.weight !== 1);
}

/**
 * Steady-state propagation of average rates through the graph. `sourceRate` gives records/s per source,
 * `capacity` (optional) caps what servers can serve.
 */
export function propagateRates(
  arch: ResolvedArchitecture,
  topo: Topology,
  sourceRate: (c: ResolvedComponent) => number,
  capacity?: (c: ResolvedComponent, inRecords: number, inBytes: number) => number | undefined,
  /** Extra records/s (and bytes/s) emitted by a component on top of what it receives (backfills, replays). */
  extraOut?: (c: ResolvedComponent) => { records: number; bytes: number; only?: string } | undefined,
): RateMap {
  const r: RateMap = { inRecords: new Map(), inBytes: new Map(), outRecords: new Map(), outBytes: new Map(), served: new Map(), edges: new Map() };
  for (const c of arch.components) {
    r.inRecords.set(c.id, 0);
    r.inBytes.set(c.id, 0);
  }
  for (const id of topo.order) {
    const c = arch.byId.get(id)!;
    const k = c.type.kind;
    if (k === "pool") continue;
    let inRec = r.inRecords.get(id)!;
    let inBytes = r.inBytes.get(id)!;
    if (k === "source") {
      inRec = sourceRate(c);
      inBytes = inRec * (c.type.model.source?.recordSize(c.params) ?? 1000);
    }
    const f = k === "log" || k === "source" ? { selectivity: 1, sizeFactor: 1, errorRate: 0 } : outputFactors(c);
    let served = inRec;
    if (capacity && (k === "server" || k === "sink")) {
      const cap = capacity(c, inRec, inBytes);
      if (cap !== undefined) served = Math.min(inRec, cap);
    }
    const ratio = inRec > 0 ? served / inRec : 0;
    const extra = extraOut?.(c);
    const outRec = served * (1 - f.errorRate) * f.selectivity;
    const outBytes = inBytes * ratio * (1 - f.errorRate) * f.selectivity * f.sizeFactor;
    const errRec = served * f.errorRate;
    const errBytes = inBytes * ratio * f.errorRate;
    r.served.set(id, served);
    r.outRecords.set(id, outRec + (extra?.records ?? 0));
    r.outBytes.set(id, outBytes + (extra?.bytes ?? 0));
    const flows = topo.outFlows.get(id) ?? [];
    const main = flows.filter((fl) => fl.port === "out");
    const errs = flows.filter((fl) => fl.port === "errors");
    const split = isSplit(main);
    const wsum = main.reduce((s, fl) => s + fl.weight, 0) || 1;
    const extraTo = extra?.only ? main.filter((fl) => fl.to === extra.only) : main;
    for (const fl of main) {
      const share = split ? fl.weight / wsum : 1;
      const xs = extra && extraTo.includes(fl) ? (extra.only ? 1 / extraTo.length : share) * fl.fraction : 0;
      const rec = outRec * share * fl.fraction + (extra?.records ?? 0) * xs;
      const bytes = outBytes * share * fl.fraction + (extra?.bytes ?? 0) * xs;
      r.edges.set(fl.id, { records: rec, bytes });
      r.inRecords.set(fl.to, (r.inRecords.get(fl.to) ?? 0) + rec);
      r.inBytes.set(fl.to, (r.inBytes.get(fl.to) ?? 0) + bytes);
    }
    for (const fl of errs) {
      const rec = errRec * fl.fraction;
      const bytes = errBytes * fl.fraction;
      r.edges.set(fl.id, { records: rec, bytes });
      r.inRecords.set(fl.to, (r.inRecords.get(fl.to) ?? 0) + rec);
      r.inBytes.set(fl.to, (r.inBytes.get(fl.to) ?? 0) + bytes);
    }
    r.inRecords.set(id, inRec);
    r.inBytes.set(id, inBytes);
  }
  return r;
}
