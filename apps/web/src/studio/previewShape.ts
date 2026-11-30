import { resolveTypeRef, type ArchitectureSpec } from "@preflight/core";
import { autoLayout, hostOfSpec, HOST_HEADER, HOST_PAD, isServerRef, NODE_H, NODE_W } from "../layout";
import { FAMILY_COLORS } from "../ui";

import type { PreviewShape } from "./ShapeSvg";

export type { PreviewShape };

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

/** Geometry of a design thumbnail (boxes, server frames, flow curves) from its layout, or an automatic one. */
export function previewShape(spec: ArchitectureSpec): PreviewShape | undefined {
  const ids = Object.keys(spec.components ?? {});
  if (ids.length === 0) return undefined;
  const layout = ids.every((id) => spec.layout?.[id]) ? spec.layout! : autoLayout(spec, true);
  const servers = ids.filter((id) => isServerRef(spec.components[id].type));
  const boxes = ids
    .filter((id) => !servers.includes(id) && layout[id])
    .map((id) => {
      const r = resolveTypeRef(spec.components[id].type);
      return { id, x: layout[id].x, y: layout[id].y, color: r?.preset?.color ?? (r ? FAMILY_COLORS[r.type.family] : "#888888") };
    });
  const frames = servers
    .map((h) => {
      const rs = boxes.filter((b) => hostOfSpec(spec, b.id) === h);
      if (!rs.length) return layout[h] ? { id: h, x: layout[h].x, y: layout[h].y, w: 300, h: 150 } : undefined;
      const x0 = Math.min(...rs.map((r) => r.x)) - HOST_PAD;
      const y0 = Math.min(...rs.map((r) => r.y)) - HOST_HEADER - 12;
      const x1 = Math.max(...rs.map((r) => r.x)) + NODE_W + HOST_PAD;
      const y1 = Math.max(...rs.map((r) => r.y)) + NODE_H + HOST_PAD;
      return { id: h, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    })
    .filter((f): f is PreviewShape["frames"][number] => !!f);
  const pos = new Map(boxes.map((b) => [b.id, b]));
  const edges = flowPairs(spec)
    .map(([a, b]) => [pos.get(a), pos.get(b)] as const)
    .filter(([a, b]) => a && b)
    .map(([a, b]) => {
      const sx = a!.x + NODE_W;
      const sy = a!.y + NODE_H / 2;
      const tx = b!.x;
      const ty = b!.y + NODE_H / 2;
      const dx = Math.max(40, Math.abs(tx - sx) * 0.45);
      return `M${sx},${sy} C${sx + dx},${sy} ${tx - dx},${ty} ${tx},${ty}`;
    });
  const xs = [...boxes.map((b) => b.x), ...frames.map((f) => f.x)];
  const ys = [...boxes.map((b) => b.y), ...frames.map((f) => f.y)];
  const x2 = [...boxes.map((b) => b.x + NODE_W), ...frames.map((f) => f.x + f.w)];
  const y2 = [...boxes.map((b) => b.y + NODE_H), ...frames.map((f) => f.y + f.h)];
  const pad = 40;
  const minX = Math.min(...xs) - pad;
  const minY = Math.min(...ys) - pad;
  return { boxes, frames, edges, vb: `${minX} ${minY} ${Math.max(...x2) - minX + pad} ${Math.max(...y2) - minY + pad}` };
}
