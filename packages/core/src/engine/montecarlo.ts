import type { Params } from "../catalog/types";
import { createRng, deriveSeed, normal, triangular, type Rng } from "../random";
import type { Distribution, ResolvedArchitecture, ResolvedComponent } from "../spec/types";
import { Histogram, type HistogramJSON } from "./histogram";
import { simulate, type SimulateOptions } from "./simulate";
import type { SimResult } from "./types";

export interface Stat {
  mean: number;
  min: number;
  p5: number;
  p10: number;
  p50: number;
  p90: number;
  p95: number;
  max: number;
}

export function stat(values: number[]): Stat {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const infinite = values.length - v.length;
  if (v.length === 0) return { mean: Infinity, min: Infinity, p5: Infinity, p10: Infinity, p50: Infinity, p90: Infinity, p95: Infinity, max: Infinity };
  const all = [...v, ...Array(infinite).fill(Infinity)];
  const q = (p: number) => {
    const idx = (all.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (!Number.isFinite(all[hi])) return Number.isFinite(all[lo]) && idx === lo ? all[lo] : Infinity;
    return all[lo] + (all[hi] - all[lo]) * (idx - lo);
  };
  const mean = infinite > 0 ? Infinity : v.reduce((s, x) => s + x, 0) / v.length;
  return { mean, min: all[0], p5: q(0.05), p10: q(0.1), p50: q(0.5), p90: q(0.9), p95: q(0.95), max: all[all.length - 1] };
}

/** Wilson score interval for a proportion. */
export function wilson(successes: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export function sampleDistribution(d: Distribution, rng: Rng): number {
  if (d.kind === "triangular") return triangular(rng, d.low, d.mode, d.high);
  const sigma = Math.sqrt(Math.log(1 + d.cv * d.cv));
  return d.median * Math.exp(sigma * normal(rng));
}

/** Quantile of a distribution (used by sensitivity analysis). */
export function distributionQuantile(d: Distribution, q: number): number {
  if (d.kind === "triangular") {
    const { low, mode, high } = d;
    const f = (mode - low) / Math.max(1e-12, high - low);
    return q < f ? low + Math.sqrt(q * (high - low) * (mode - low)) : high - Math.sqrt((1 - q) * (high - low) * (high - mode));
  }
  const sigma = Math.sqrt(Math.log(1 + d.cv * d.cv));
  // inverse normal via rational approximation
  return d.median * Math.exp(sigma * inverseNormal(q));
}

export function inverseNormal(p: number): number {
  // Acklam's algorithm
  const a = [-39.69683028665376, 220.9460984245205, -275.928510446969, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  const q = Math.min(1 - 1e-12, Math.max(1e-12, p));
  if (q < pl) {
    const r = Math.sqrt(-2 * Math.log(q));
    return (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1);
  }
  if (q > 1 - pl) {
    const r = Math.sqrt(-2 * Math.log(1 - q));
    return -(((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1);
  }
  const r = q - 0.5;
  const s = r * r;
  return ((((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r) / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1);
}

/** Returns a copy of the architecture with every uncertain parameter replaced by a sample. */
export function sampleArchitecture(arch: ResolvedArchitecture, rng: Rng): { arch: ResolvedArchitecture; samples: Record<string, Record<string, number>> } {
  const samples: Record<string, Record<string, number>> = {};
  const components: ResolvedComponent[] = arch.components.map((c) => {
    const keys = Object.keys(c.distributions);
    if (keys.length === 0) return c;
    const params: Params = { ...c.params };
    const s: Record<string, number> = {};
    for (const k of keys) {
      const v = sampleDistribution(c.distributions[k], rng);
      params[k] = v;
      s[k] = v;
    }
    samples[c.id] = s;
    return { ...c, params };
  });
  return { arch: withComponents(arch, components), samples };
}

export function withComponents(arch: ResolvedArchitecture, components: ResolvedComponent[]): ResolvedArchitecture {
  return { ...arch, components, byId: new Map(components.map((c) => [c.id, c])) };
}

export function applySamples(arch: ResolvedArchitecture, samples: Record<string, Record<string, number>>): ResolvedArchitecture {
  const components = arch.components.map((c) => (samples[c.id] ? { ...c, params: { ...c.params, ...samples[c.id] } } : c));
  return withComponents(arch, components);
}

export interface MonteCarloOptions extends Omit<SimulateOptions, "seed" | "noSeries"> {
  runs?: number;
  seed?: number;
  /** Sample uncertain parameters (default true). With false only traffic noise and failures vary. */
  sampleParams?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface SloStat {
  name: string;
  type: string;
  description: string;
  threshold: number;
  unit: string;
  passRate: number;
  passCi: [number, number];
  value: Stat;
}

export interface MonteCarloResult {
  architecture: string;
  scenario: string;
  runs: number;
  currency: string;
  monthlyCost: Stat;
  costByComponent: Record<string, Stat>;
  slos: SloStat[];
  loss: { probability: number; records: Stat };
  nodes: Array<{
    id: string;
    label: string;
    peakOfferedLoad: Stat;
    peakUtilization: Stat;
    maxLagSeconds: Stat;
    saturatedProbability: number;
    downProbability: number;
  }>;
  latency: Record<string, HistogramJSON>;
  /** The run closest to the median monthly cost, with full time series. */
  representative: SimResult;
  uncertainParameters: Array<{ component: string; param: string; distribution: Distribution; explicit: boolean }>;
  durationMs: number;
}

export function monteCarlo(arch: ResolvedArchitecture, opts: MonteCarloOptions = {}): MonteCarloResult {
  const started = Date.now();
  const runs = Math.max(1, Math.min(2000, opts.runs ?? 30));
  const scenarioName = opts.scenario ?? "baseline";
  const baseSeed = opts.seed ?? arch.scenarios.get(scenarioName)?.seed ?? arch.settings.seed;
  const sampleParams = opts.sampleParams ?? true;
  const results: SimResult[] = [];
  const sampleSets: Array<Record<string, Record<string, number>>> = [];
  const latency = new Map<string, Histogram>();
  for (let i = 0; i < runs; i++) {
    const seed = deriveSeed(baseSeed, i);
    const rng = createRng(deriveSeed(seed, "params"));
    const sampled = sampleParams ? sampleArchitecture(arch, rng) : { arch, samples: {} };
    sampleSets.push(sampled.samples);
    const r = simulate(sampled.arch, { ...opts, seed, noSeries: true });
    results.push(r);
    for (const [k, h] of Object.entries(r.latency)) {
      const acc = latency.get(k) ?? new Histogram();
      acc.merge(Histogram.fromJSON(h));
      latency.set(k, acc);
    }
    opts.onProgress?.(i + 1, runs);
  }
  const costs = results.map((r) => r.monthlyCost);
  const median = stat(costs).p50;
  let repIdx = 0;
  let best = Infinity;
  costs.forEach((c, i) => {
    const d = Math.abs(c - median);
    if (d < best) {
      best = d;
      repIdx = i;
    }
  });
  const repArch = applySamples(arch, sampleSets[repIdx]);
  const representative = simulate(repArch, { ...opts, seed: deriveSeed(baseSeed, repIdx) });

  const costByComponent: Record<string, Stat> = {};
  for (const c of arch.components) costByComponent[c.id] = stat(results.map((r) => r.costByComponent[c.id] ?? 0));

  const slos: SloStat[] = arch.slos.map((s, k) => {
    const passes = results.filter((r) => r.slos[k]?.pass).length;
    const first = results[0].slos[k];
    return {
      name: s.name,
      type: s.type,
      description: first?.description ?? s.name,
      threshold: s.threshold,
      unit: first?.unit ?? "seconds",
      passRate: passes / runs,
      passCi: wilson(passes, runs),
      value: stat(results.map((r) => r.slos[k]?.value ?? NaN)),
    };
  });

  const nodes = arch.components.map((c, i) => ({
    id: c.id,
    label: c.label,
    peakOfferedLoad: stat(results.map((r) => r.nodes[i].peakOfferedLoad)),
    peakUtilization: stat(results.map((r) => r.nodes[i].peakUtilization)),
    maxLagSeconds: stat(results.map((r) => r.nodes[i].maxLagSeconds)),
    saturatedProbability: results.filter((r) => r.nodes[i].saturatedSeconds > 0).length / runs,
    downProbability: results.filter((r) => r.nodes[i].downSeconds > 0).length / runs,
  }));

  const uncertainParameters = arch.components.flatMap((c) =>
    Object.entries(c.distributions).map(([param, distribution]) => ({ component: c.id, param, distribution, explicit: c.explicit.includes(param) })),
  );

  return {
    architecture: arch.name,
    scenario: scenarioName,
    runs,
    currency: arch.settings.currency,
    monthlyCost: stat(costs),
    costByComponent,
    slos,
    loss: { probability: results.filter((r) => r.lost.total > 0.5).length / runs, records: stat(results.map((r) => r.lost.total)) },
    nodes,
    latency: Object.fromEntries([...latency].map(([k, h]) => [k, h.toJSON()])),
    representative,
    uncertainParameters,
    durationMs: Date.now() - started,
  };
}
