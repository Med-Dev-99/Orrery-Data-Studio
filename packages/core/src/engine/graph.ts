import { num } from "../catalog/common";
import { hotPartitionShare } from "../random";
import type { ResolvedArchitecture, ResolvedComponent, ResolvedFlow } from "../spec/types";

export interface Topology {
  /** Topological order (cycle tolerant: nodes on cycles are appended in declaration order). */
  order: string[];
  outFlows: Map<string, ResolvedFlow[]>;
  inFlows: Map<string, ResolvedFlow[]>;
  /** Source ids whose data reaches each component. */
  sourcesUpstream: Map<string, string[]>;
}

export function buildTopology(arch: ResolvedArchitecture): Topology {
  const outFlows = new Map<string, ResolvedFlow[]>();
  const inFlows = new Map<string, ResolvedFlow[]>();
  for (const c of arch.components) {
    outFlows.set(c.id, []);
    inFlows.set(c.id, []);
  }
  for (const f of arch.flows) {
    outFlows.get(f.from)!.push(f);
    inFlows.get(f.to)!.push(f);
  }
  const indeg = new Map<string, number>();
  for (const c of arch.components) indeg.set(c.id, inFlows.get(c.id)!.length);
  const queue = arch.components.filter((c) => indeg.get(c.id) === 0).map((c) => c.id);
  const order: string[] = [];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const f of outFlows.get(id)!) {
      const d = (indeg.get(f.to) ?? 0) - 1;
      indeg.set(f.to, d);
      if (d <= 0 && !seen.has(f.to)) queue.push(f.to);
    }
  }
  for (const c of arch.components) if (!seen.has(c.id)) order.push(c.id);

  const sourcesUpstream = new Map<string, string[]>();
  for (const id of order) {
    const c = arch.byId.get(id)!;
    const set = new Set<string>(c.type.kind === "source" ? [id] : []);
    for (const f of inFlows.get(id)!) for (const s of sourcesUpstream.get(f.from) ?? []) set.add(s);
    sourcesUpstream.set(id, [...set]);
  }
  // Second pass so nodes on cycles see sources that arrive through the back edge.
  for (const id of order) {
    const set = new Set(sourcesUpstream.get(id));
    for (const f of inFlows.get(id)!) for (const s of sourcesUpstream.get(f.from) ?? []) set.add(s);
    sourcesUpstream.set(id, [...set]);
  }
  return { order, outFlows, inFlows, sourcesUpstream };
}

export function descendants(topo: Topology, id: string): Set<string> {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const n = stack.pop()!;
    for (const f of topo.outFlows.get(n) ?? []) {
      if (!out.has(f.to)) {
        out.add(f.to);
        stack.push(f.to);
      }
    }
  }
  return out;
}

export function ancestors(topo: Topology, id: string): Set<string> {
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
  return out;
}

/** All simple paths from → to (bounded). */
export function allPaths(topo: Topology, from: string, to: string, limit = 64): string[][] {
  const out: string[][] = [];
  const path: string[] = [from];
  const onPath = new Set([from]);
  const dfs = (n: string) => {
    if (out.length >= limit) return;
    if (n === to) {
      out.push([...path]);
      return;
    }
    for (const f of topo.outFlows.get(n) ?? []) {
      if (onPath.has(f.to)) continue;
      onPath.add(f.to);
      path.push(f.to);
      dfs(f.to);
      path.pop();
      onPath.delete(f.to);
    }
  };
  dfs(from);
  return out;
}

/** The partitioned log directly upstream of a component (smallest partition count if several). */
export function upstreamPartitions(arch: ResolvedArchitecture, topo: Topology, id: string): { log?: ResolvedComponent; partitions?: number } {
  let best: { log?: ResolvedComponent; partitions?: number } = {};
  for (const f of topo.inFlows.get(id) ?? []) {
    const up = arch.byId.get(f.from)!;
    if (up.type.kind !== "log") continue;
    const p = up.type.model.log!.partitions(up.params);
    if (p !== undefined && (best.partitions === undefined || p < best.partitions)) best = { log: up, partitions: p };
  }
  return best;
}

/** Key distribution of the dominant upstream source. */
export function keyInfo(arch: ResolvedArchitecture, topo: Topology, id: string): { source: string; keys: number; skew: number } | undefined {
  let best: { source: string; keys: number; skew: number; rate: number } | undefined;
  for (const sid of topo.sourcesUpstream.get(id) ?? []) {
    const s = arch.byId.get(sid)!;
    const rate = s.type.model.source?.rate(s.params) ?? 0;
    const keys = num(s.params, "keys", 0);
    if (!(keys > 0)) continue;
    if (!best || rate > best.rate) best = { source: sid, keys, skew: num(s.params, "keySkew", 0), rate };
  }
  return best && { source: best.source, keys: best.keys, skew: best.skew };
}

/**
 * Share of a component's traffic handled by its busiest instance, from key skew and partitioning.
 * `keyShareOverride` models a hot_key incident (one key suddenly carrying a share of traffic).
 */
export function busiestInstanceShare(
  c: ResolvedComponent,
  instances: number,
  partitions: number | undefined,
  key: { keys: number; skew: number } | undefined,
  keyShareOverride = 0,
): number | undefined {
  const partitionBound = c.type.partitionedConsumer && partitions !== undefined;
  if (!c.type.keyed && !partitionBound) return undefined;
  if (!key && !(keyShareOverride > 0)) return undefined;
  const top = (units: number) => {
    const base = key ? hotPartitionShare(key.keys, key.skew, units) : 1 / Math.max(1, units);
    if (keyShareOverride > 0) return Math.max(base, keyShareOverride + (1 - keyShareOverride) / Math.max(1, units));
    return base;
  };
  if (partitionBound) {
    const P = Math.max(1, partitions!);
    const pShare = top(P);
    const n = Math.max(1, Math.min(instances, P));
    if (n >= P) return pShare;
    const per = Math.ceil(P / n);
    return Math.min(1, pShare + ((per - 1) * (1 - pShare)) / Math.max(1, P - 1));
  }
  return top(Math.max(1, Math.round(instances)));
}
