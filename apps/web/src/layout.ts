import dagre from "@dagrejs/dagre";
import { resolveTypeRef, type ArchitectureSpec } from "@preflight/core";

import { HOST_EMPTY, HOST_HEADER, HOST_PAD, NODE_H, NODE_W } from "./dims";

export { HOST_EMPTY, HOST_HEADER, HOST_PAD, NODE_H, NODE_W };

function flowPairs(spec: ArchitectureSpec): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const f of spec.flows ?? []) {
    if (typeof f !== "string") {
      out.push([f.from.split(".")[0], f.to]);
      continue;
    }
    const segs = f.split("->").map((s) => s.split(",").map((x) => x.trim().split(".")[0]));
    for (let i = 0; i < segs.length - 1; i++) for (const a of segs[i]) for (const b of segs[i + 1]) out.push([a, b]);
  }
  return out;
}

export function isServerRef(typeRef: string): boolean {
  return !!resolveTypeRef(typeRef)?.type.model.host;
}

/** Server each component runs on, from the spec (component-level `host:` or params.host). */
export function hostOfSpec(spec: ArchitectureSpec, id: string): string | undefined {
  const c = spec.components[id];
  if (!c) return undefined;
  const h = c.host ?? (typeof c.params?.host === "string" ? (c.params.host as string) : undefined);
  return h && spec.components[h] && isServerRef(spec.components[h].type) ? h : undefined;
}

/**
 * Left-to-right layered layout. Servers are compound nodes: their residents are laid out inside them, and the
 * server frame is sized from its residents at render time (only empty servers keep their own position).
 */
export function autoLayout(spec: ArchitectureSpec, keepExisting = true): Record<string, { x: number; y: number }> {
  const ids = Object.keys(spec.components);
  const servers = new Set(ids.filter((id) => isServerRef(spec.components[id].type)));
  const hostOf = new Map(ids.map((id) => [id, hostOfSpec(spec, id)] as const).filter(([, h]) => h) as Array<[string, string]>);
  const compound = hostOf.size > 0;
  const g = new dagre.graphlib.Graph({ compound });
  g.setGraph({ rankdir: "LR", nodesep: compound ? 34 : 22, ranksep: compound ? 70 : 46, marginx: 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) {
    if (servers.has(id) && [...hostOf.values()].includes(id)) {
      g.setNode(id, { paddingTop: HOST_HEADER + 10, paddingBottom: HOST_PAD, paddingLeft: HOST_PAD, paddingRight: HOST_PAD });
    } else if (servers.has(id)) g.setNode(id, { width: HOST_EMPTY.w, height: HOST_EMPTY.h });
    else g.setNode(id, { width: NODE_W, height: NODE_H });
  }
  for (const [id, h] of hostOf) g.setParent(id, h);
  const leaf = (id: string) => !(servers.has(id) && [...hostOf.values()].includes(id));
  for (const [a, b] of flowPairs(spec)) if (g.hasNode(a) && g.hasNode(b) && leaf(a) && leaf(b)) g.setEdge(a, b);
  // Pools (warehouses/orchestrators) sit near what references them; servers are frames, not neighbours.
  for (const [id, c] of Object.entries(spec.components)) {
    for (const [k, v] of Object.entries(c.params ?? {})) {
      if (k === "host" || typeof v !== "string" || !g.hasNode(v) || v === id || !leaf(v) || !leaf(id)) continue;
      g.setEdge(v, id, { weight: 0.2, minlen: 1 });
    }
  }
  dagre.layout(g);
  const out: Record<string, { x: number; y: number }> = {};
  for (const id of ids) {
    const existing = keepExisting ? spec.layout?.[id] : undefined;
    if (existing) {
      out[id] = existing;
      continue;
    }
    const n = g.node(id);
    if (!n) continue;
    const w = n.width ?? NODE_W;
    const h = n.height ?? NODE_H;
    out[id] = { x: Math.round(n.x - w / 2), y: Math.round(n.y - h / 2) };
  }
  return out;
}
