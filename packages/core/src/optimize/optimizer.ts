import type { ParamDef } from "../catalog/types";
import { applyPatches, type SpecPatch } from "../spec/patch";
import { resolveArchitecture } from "../spec/resolve";
import type { ArchitectureSpec, ResolvedArchitecture } from "../spec/types";
import { monteCarlo } from "../engine/montecarlo";
import { parseDuration } from "../units";
import { analyzeHosting } from "../hosting/analysis";
import { getHostPlan, plansOfLine } from "../catalog/hostplans";
import { analyze } from "../analysis/analytic";

export interface Knob {
  component: string;
  param: string;
  def: ParamDef;
  candidates: Array<number | string>;
}

export interface Evaluation {
  spec: ArchitectureSpec;
  arch?: ResolvedArchitecture;
  cost: number;
  maxRho: number;
  violation: number;
  feasible: boolean;
  failing: string[];
}

export interface OptimizeOptions {
  scenario?: string;
  /** Target max utilisation at peak (default: spec headroom). */
  headroom?: number;
  maxIterations?: number;
  /** Monte Carlo runs to verify the result (0 = skip). */
  verifyRuns?: number;
  /** Restrict to these components. */
  components?: string[];
}

export interface OptimizeResult {
  feasible: boolean;
  before: { cost: number; maxRho: number; failing: string[] };
  after: { cost: number; maxRho: number; failing: string[] };
  changes: Array<{ component: string; param: string; from: unknown; to: unknown }>;
  patches: SpecPatch[];
  spec: ArchitectureSpec;
  pareto: Array<{ cost: number; maxRho: number; changes: number }>;
  evaluations: number;
  verification?: { runs: number; sloPassRates: Record<string, number>; monthlyCostP50: number; monthlyCostP90: number };
  notes: string[];
}

// Reliability knobs are never traded for cost.
const EXCLUDED = new Set(["retention", "replication", "minReplicas"]);

function asNumber(v: number | string): number {
  if (typeof v === "number") return v;
  try {
    return parseDuration(v);
  } catch {
    return Number.NaN;
  }
}

export function collectKnobs(arch: ResolvedArchitecture, only?: string[]): Knob[] {
  const knobs: Knob[] = [];
  for (const c of arch.components) {
    if (only && !only.includes(c.id)) continue;
    for (const def of c.type.params) {
      if (!def.tunable || EXCLUDED.has(def.key)) continue;
      const cur = c.params[def.key];
      if (cur === undefined) continue;
      // Initial replica counts matter only without autoscaling.
      if (def.key === "replicas" && c.type.model.autoscale?.(c.params)) continue;
      const t = def.tunable;
      let candidates: Array<number | string> = [];
      if (t.options) candidates = def.kind === "enum" ? t.options : t.options;
      // Server plans: only the same product line, cheapest first (no silent provider switch).
      if (c.type.model.host && def.key === "plan") {
        const plan = getHostPlan(String(cur));
        candidates = plan ? plansOfLine(plan.line).map((p) => p.id) : [String(cur)];
      }
      else if (t.scale === "pow2") {
        for (let v = Math.max(1, t.min); v <= t.max; v *= 2) candidates.push(v);
      } else {
        const step = t.step ?? 1;
        const n = Math.floor((t.max - t.min) / step) + 1;
        if (n <= 60) for (let v = t.min; v <= t.max + 1e-9; v += step) candidates.push(Number(v.toFixed(6)));
        else {
          // Geometric grid for wide ranges.
          for (let v = t.min; v <= t.max * 1.0001; v = Math.max(v + step, Math.round((v * 1.25) / step) * step)) candidates.push(v);
          if (candidates[candidates.length - 1] !== t.max) candidates.push(t.max);
        }
      }
      // Never trade redundancy for cost: stateful components keep at least 2 instances.
      if (c.type.stateful && ["nodes", "brokers", "replicas", "tasks"].includes(def.key) && typeof cur === "number" && cur >= 2) {
        candidates = candidates.filter((v) => asNumber(v) >= 2);
      }
      knobs.push({ component: c.id, param: def.key, def, candidates });
    }
  }
  return knobs;
}

function currentIndex(knob: Knob, value: unknown): number {
  const cands = knob.candidates;
  if (typeof value === "string" && cands.includes(value)) return cands.indexOf(value);
  const v = typeof value === "number" ? value : asNumber(String(value));
  let best = 0;
  let bestD = Infinity;
  cands.forEach((c, i) => {
    const d = Math.abs(asNumber(c) - v);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/**
 * Cheapest configuration that keeps peak utilisation under the headroom target and every analytic SLO passing.
 * Repair (greedy, best violation reduction) then steepest cost descent over tunable knobs; verified by Monte Carlo.
 */
export function optimize(spec: ArchitectureSpec, opts: OptimizeOptions = {}): OptimizeResult {
  const first = resolveArchitecture(spec);
  if (!first.arch) throw new Error(`Spec is invalid: ${first.issues.filter((i) => i.severity === "error").map((i) => i.message).join("; ")}`);
  const headroom = opts.headroom ?? first.arch.settings.headroom;
  const knobs = collectKnobs(first.arch, opts.components);
  const notes: string[] = [];
  const cache = new Map<string, Evaluation>();
  let evaluations = 0;
  const pareto: OptimizeResult["pareto"] = [];

  const evaluate = (s: ArchitectureSpec): Evaluation => {
    const key = JSON.stringify(s.components);
    const hit = cache.get(key);
    if (hit) return hit;
    evaluations++;
    const r = resolveArchitecture(s);
    if (!r.arch) {
      const e = { spec: s, cost: Infinity, maxRho: Infinity, violation: Infinity, feasible: false, failing: ["invalid spec"] };
      cache.set(key, e);
      return e;
    }
    const peak = analyze(r.arch, { scenario: opts.scenario, load: "peak" });
    const avg = analyze(r.arch, { scenario: opts.scenario, load: "avg" });
    let violation = 0;
    const failing: string[] = [];
    for (const n of peak.nodes) {
      if (n.kind === "pool" || n.kind === "source" || !(n.lambdaIn > 0) || !Number.isFinite(n.rho)) continue;
      if (n.kind === "batch") {
        if (n.rho > 1) {
          violation += n.rho - 1;
          failing.push(`${n.id} overruns its schedule`);
        }
        continue;
      }
      if (n.rho > headroom) {
        violation += n.rho - headroom;
        failing.push(`${n.id} at ${(n.rho * 100).toFixed(0)}%`);
      }
    }
    if (!Number.isFinite(peak.maxRho)) {
      violation += 100;
      failing.push("a component has zero capacity");
    }
    for (const s2 of peak.slos) {
      if (s2.pass || s2.type === "cost" || s2.type === "availability") continue;
      const v = Number.isFinite(s2.value) ? s2.value : s2.threshold * 10;
      violation += s2.type === "deadline" ? Math.max(0.01, (v - s2.threshold) / 3600) : Math.max(0.01, v / Math.max(1e-9, s2.threshold) - 1);
      failing.push(`SLO ${s2.name}`);
    }
    for (const b of peak.batch) {
      if (b.failureReason) {
        violation += 10;
        failing.push(`${b.id}: ${b.failureReason}`);
      }
    }
    // Servers must fit their residents: memory and disk are hard limits, CPU keeps the headroom target.
    if (r.arch.components.some((c) => c.type.model.host)) {
      for (const sv of analyzeHosting(r.arch, { scenario: opts.scenario, peak, avg }).servers) {
        if (sv.memReserved > sv.availableMemGb * 0.9) {
          violation += 1 + sv.memReserved / sv.availableMemGb;
          failing.push(`${sv.id} memory ${sv.memReserved.toFixed(1)}/${sv.availableMemGb.toFixed(1)} GB`);
        }
        if (sv.diskUsedGb > sv.diskGb) {
          violation += 1 + sv.diskUsedGb / sv.diskGb;
          failing.push(`${sv.id} disk ${Math.round(sv.diskUsedGb)}/${sv.diskGb} GB`);
        }
        if (sv.cpuPeak > sv.availableCpu * headroom) {
          violation += sv.cpuPeak / sv.availableCpu - headroom;
          failing.push(`${sv.id} CPU ${(sv.cpuPeak / sv.availableCpu * 100).toFixed(0)}%`);
        }
        const gpu = Math.max(0, ...sv.residents.map((x) => x.gpuGb));
        if (gpu > sv.gpuGb) {
          violation += 10;
          failing.push(`${sv.id} has no GPU for its residents`);
        }
      }
    }
    const e: Evaluation = { spec: s, arch: r.arch, cost: avg.monthlyCost, maxRho: peak.maxRho, violation, feasible: violation === 0, failing };
    cache.set(key, e);
    if (e.feasible) pareto.push({ cost: e.cost, maxRho: e.maxRho, changes: 0 });
    return e;
  };

  const resolvedParam = (e: Evaluation, k: Knob) => e.arch?.byId.get(k.component)?.params[k.param];
  const neighbours = (e: Evaluation): ArchitectureSpec[] => {
    const out: ArchitectureSpec[] = [];
    const s = e.spec;
    for (const k of knobs) {
      const idx = currentIndex(k, resolvedParam(e, k));
      for (const d of [-2, -1, 1, 2]) {
        const j = idx + d;
        if (j < 0 || j >= k.candidates.length) continue;
        out.push(applyPatches(s, [{ op: "setParam", component: k.component, param: k.param, value: k.candidates[j] }]));
      }
    }
    return out;
  };

  const startEval = evaluate(spec);
  let current = startEval;
  const maxIter = opts.maxIterations ?? 60;
  // Repair: reduce constraint violation, preferring cheap moves.
  for (let i = 0; i < maxIter && !current.feasible; i++) {
    let best: Evaluation | undefined;
    let bestScore = -Infinity;
    for (const n of neighbours(current)) {
      const e = evaluate(n);
      const gain = current.violation - e.violation;
      if (gain <= 1e-9) continue;
      const dCost = Math.max(1, e.cost - current.cost);
      const score = e.feasible ? 1e6 - e.cost : gain / dCost;
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    if (!best) {
      notes.push(`Could not satisfy: ${current.failing.join(", ")}. The design needs a structural change (e.g. more partitions, another engine) beyond parameter tuning.`);
      break;
    }
    current = best;
  }
  // Descent: cheapest feasible neighbour until no improvement.
  if (current.feasible) {
    for (let i = 0; i < maxIter; i++) {
      let best: Evaluation | undefined;
      for (const n of neighbours(current)) {
        const e = evaluate(n);
        if (e.feasible && e.cost < (best?.cost ?? current.cost) - 0.005 * current.cost) best = e;
      }
      if (!best) break;
      current = best;
    }
  }
  // Report.
  const changes: OptimizeResult["changes"] = [];
  const patches: SpecPatch[] = [];
  for (const k of knobs) {
    const from = resolvedParam(startEval, k);
    const to = resolvedParam(current, k);
    if (JSON.stringify(from) !== JSON.stringify(to)) {
      const raw = current.spec.components[k.component]?.params?.[k.param];
      changes.push({ component: k.component, param: k.param, from: spec.components[k.component]?.params?.[k.param] ?? from, to: raw ?? to });
      patches.push({ op: "setParam", component: k.component, param: k.param, value: (raw ?? to) as number | string });
    }
  }
  const front = pareto
    .filter((p) => !pareto.some((o) => o !== p && o.cost <= p.cost && o.maxRho <= p.maxRho && (o.cost < p.cost || o.maxRho < p.maxRho)))
    .sort((a, b) => a.cost - b.cost)
    .slice(0, 20);
  let verification: OptimizeResult["verification"];
  if ((opts.verifyRuns ?? 0) > 0 && current.feasible) {
    const arch = resolveArchitecture(current.spec).arch!;
    const mc = monteCarlo(arch, { scenario: opts.scenario, runs: opts.verifyRuns });
    verification = {
      runs: mc.runs,
      sloPassRates: Object.fromEntries(mc.slos.map((s) => [s.name, s.passRate])),
      monthlyCostP50: mc.monthlyCost.p50,
      monthlyCostP90: mc.monthlyCost.p90,
    };
    const weak = mc.slos.filter((s) => s.passRate < 0.9);
    if (weak.length) notes.push(`Monte Carlo: ${weak.map((s) => `${s.name} holds in ${(s.passRate * 100).toFixed(0)}% of runs`).join(", ")}. Re-run with a lower headroom (e.g. --headroom 0.65) for more safety margin.`);
  }
  if (startEval.feasible && changes.length === 0) notes.push("Already at a local optimum for the tunable parameters.");
  return {
    feasible: current.feasible,
    before: { cost: startEval.cost, maxRho: startEval.maxRho, failing: startEval.failing },
    after: { cost: current.cost, maxRho: current.maxRho, failing: current.failing },
    changes,
    patches,
    spec: current.spec,
    pareto: front,
    evaluations,
    verification,
    notes,
  };
}
