import { cloneSpec } from "./yaml";
import type { ArchitectureSpec, ComponentSpec, FlowSpec, RawParamValue } from "./types";

/** A small, serialisable edit language shared by review fixes, the optimizer, the UI and AI agents. */
export type SpecPatch =
  | { op: "setParam"; component: string; param: string; value: RawParamValue }
  | { op: "addComponent"; id: string; component: ComponentSpec }
  | { op: "removeComponent"; id: string }
  | { op: "addFlow"; flow: FlowSpec }
  | { op: "removeFlow"; from: string; to: string }
  /** Insert `id` between from → to (replaces the direct flow). */
  | { op: "insertBetween"; from: string; to: string; id: string; component: ComponentSpec }
  | { op: "setData"; component: string; classification?: string; residency?: string };

function flowEnds(f: FlowSpec): Array<{ from: string; to: string }> {
  if (typeof f !== "string") return [{ from: f.from.split(".")[0], to: f.to }];
  const segs = f.split("->").map((s) => s.split(",").map((x) => x.trim().split(".")[0]));
  const out: Array<{ from: string; to: string }> = [];
  for (let i = 0; i < segs.length - 1; i++) for (const a of segs[i]) for (const b of segs[i + 1]) out.push({ from: a, to: b });
  return out;
}

export function applyPatches(spec: ArchitectureSpec, patches: SpecPatch[]): ArchitectureSpec {
  const out = cloneSpec(spec);
  out.flows = out.flows ?? [];
  for (const p of patches) {
    switch (p.op) {
      case "setParam": {
        const c = out.components[p.component];
        if (!c) throw new Error(`setParam: unknown component "${p.component}"`);
        c.params = { ...(c.params ?? {}), [p.param]: p.value };
        break;
      }
      case "addComponent":
        if (out.components[p.id]) throw new Error(`addComponent: "${p.id}" already exists`);
        out.components[p.id] = p.component;
        break;
      case "removeComponent":
        delete out.components[p.id];
        out.flows = out.flows.filter((f) => !flowEnds(f).some((e) => e.from === p.id || e.to === p.id));
        if (out.layout) delete out.layout[p.id];
        break;
      case "addFlow":
        out.flows.push(p.flow);
        break;
      case "removeFlow":
        out.flows = removeFlow(out.flows, p.from, p.to);
        break;
      case "insertBetween":
        if (out.components[p.id]) throw new Error(`insertBetween: "${p.id}" already exists`);
        out.components[p.id] = p.component;
        out.flows = removeFlow(out.flows, p.from, p.to);
        out.flows.push(`${p.from} -> ${p.id}`, `${p.id} -> ${p.to}`);
        break;
      case "setData": {
        const c = out.components[p.component];
        if (!c) throw new Error(`setData: unknown component "${p.component}"`);
        c.data = { ...(c.data ?? {}), ...(p.classification ? { classification: p.classification as never } : {}), ...(p.residency ? { residency: p.residency } : {}) };
        break;
      }
    }
  }
  return out;
}

/** Removes one edge, splitting chained/fan-out string flows when needed. */
function removeFlow(flows: FlowSpec[], from: string, to: string): FlowSpec[] {
  const result: FlowSpec[] = [];
  for (const f of flows) {
    const ends = flowEnds(f);
    if (!ends.some((e) => e.from === from && e.to === to)) {
      result.push(f);
      continue;
    }
    if (typeof f !== "string") continue;
    // Re-expand the remaining edges of a chained/fan-out flow, keeping ports.
    const segs = f.split("->").map((s) => s.split(",").map((x) => x.trim()));
    for (let i = 0; i < segs.length - 1; i++) {
      for (const a of segs[i]) {
        for (const b of segs[i + 1]) {
          if (a.split(".")[0] === from && b.split(".")[0] === to) continue;
          result.push(`${a} -> ${b.split(".")[0]}`);
        }
      }
    }
  }
  return result;
}

export function describePatch(p: SpecPatch): string {
  switch (p.op) {
    case "setParam":
      return `set ${p.component}.${p.param} = ${typeof p.value === "object" ? JSON.stringify(p.value) : String(p.value)}`;
    case "addComponent":
      return `add component ${p.id} (${p.component.type})`;
    case "removeComponent":
      return `remove component ${p.id}`;
    case "addFlow":
      return `add flow ${typeof p.flow === "string" ? p.flow : `${p.flow.from} -> ${p.flow.to}`}`;
    case "removeFlow":
      return `remove flow ${p.from} -> ${p.to}`;
    case "insertBetween":
      return `insert ${p.id} (${p.component.type}) between ${p.from} and ${p.to}`;
    case "setData":
      return `set ${p.component} data classification/residency`;
  }
}
