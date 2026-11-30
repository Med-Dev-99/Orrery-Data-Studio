import { num } from "../catalog/common";
import { usl } from "../catalog/common";
import type { SpecPatch } from "../spec/patch";
import type { ResolvedArchitecture } from "../spec/types";
import { simulate } from "../engine/simulate";
import { analyze } from "../analysis/analytic";
import { capacityKnob } from "../analysis/review";

// ------------------------------------------------------------------ CSV

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

function toSeconds(ts: string, t0: number): number {
  if (/^-?\d+(\.\d+)?$/.test(ts)) return Number(ts);
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) throw new Error(`Unparseable timestamp "${ts}"`);
  return ms / 1000 - t0;
}

// ------------------------------------------------------------------ USL fitting

export interface UslFit {
  lambda1: number;
  sigma: number;
  kappa: number;
  r2: number;
  /** Instance count that maximises throughput (∞ if κ = 0). */
  peakInstances: number;
  peakThroughput: number;
  points: number;
}

/** Fits X(N) = λ·N / (1 + σ(N−1) + κN(N−1)) to (instances, throughput) load-test points (Nelder-Mead). */
export function fitUsl(points: Array<{ n: number; throughput: number }>): UslFit {
  const pts = points.filter((p) => p.n > 0 && p.throughput > 0);
  if (pts.length < 2) throw new Error("Need at least 2 load-test points (instances, throughput)");
  const one = pts.find((p) => p.n === 1);
  const lambdaGuess = one ? one.throughput : Math.max(...pts.map((p) => p.throughput / p.n));
  const sse = (x: number[]) => {
    const [l, s, k] = [Math.exp(x[0]), Math.abs(x[1]), Math.abs(x[2])];
    return pts.reduce((acc, p) => acc + (p.throughput - l * usl(p.n, s, k)) ** 2, 0);
  };
  let best = nelderMead(sse, [Math.log(lambdaGuess), 0.05, 0.001]);
  for (const s0 of [0, 0.2]) {
    const cand = nelderMead(sse, [Math.log(lambdaGuess), s0, 0.0001]);
    if (sse(cand) < sse(best)) best = cand;
  }
  const lambda1 = Math.exp(best[0]);
  const sigma = Math.abs(best[1]);
  const kappa = Math.abs(best[2]);
  const mean = pts.reduce((s, p) => s + p.throughput, 0) / pts.length;
  const sst = pts.reduce((s, p) => s + (p.throughput - mean) ** 2, 0);
  const r2 = sst > 0 ? 1 - sse(best) / sst : 1;
  const peakInstances = kappa > 0 ? Math.sqrt((1 - sigma) / kappa) : Infinity;
  const peakThroughput = Number.isFinite(peakInstances) ? lambda1 * usl(peakInstances, sigma, kappa) : Infinity;
  return { lambda1, sigma, kappa, r2, peakInstances, peakThroughput, points: pts.length };
}

export function nelderMead(f: (x: number[]) => number, x0: number[], iterations = 600): number[] {
  const n = x0.length;
  let simplex = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + (Math.abs(v) > 1e-6 ? v * 0.2 : 0.05) : v)))];
  let values = simplex.map(f);
  for (let it = 0; it < iterations; it++) {
    const idx = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
    simplex = idx.map((i) => simplex[i]);
    values = idx.map((i) => values[i]);
    if (Math.abs(values[n] - values[0]) < 1e-12 * (1 + Math.abs(values[0]))) break;
    const centroid = Array.from({ length: n }, (_, j) => simplex.slice(0, n).reduce((s, p) => s + p[j], 0) / n);
    const reflect = centroid.map((c, j) => c + (c - simplex[n][j]));
    const fr = f(reflect);
    if (fr < values[0]) {
      const expand = centroid.map((c, j) => c + 2 * (c - simplex[n][j]));
      const fe = f(expand);
      [simplex[n], values[n]] = fe < fr ? [expand, fe] : [reflect, fr];
    } else if (fr < values[n - 1]) {
      [simplex[n], values[n]] = [reflect, fr];
    } else {
      const contract = centroid.map((c, j) => c + 0.5 * (simplex[n][j] - c));
      const fc = f(contract);
      if (fc < values[n]) [simplex[n], values[n]] = [contract, fc];
      else {
        for (let i = 1; i <= n; i++) {
          simplex[i] = simplex[i].map((v, j) => simplex[0][j] + 0.5 * (v - simplex[0][j]));
          values[i] = f(simplex[i]);
        }
      }
    }
  }
  return simplex[values.indexOf(Math.min(...values))];
}

const PER_INSTANCE_PARAM: Record<string, string> = {
  "compute.flink": "throughputPerSlot",
  "compute.spark_streaming": "throughputPerCore",
  "ingest.debezium": "throughputPerTask",
  "storage.redis": "opsPerNode",
  "storage.clickhouse": "insertThroughputPerNode",
  "governance.pii_masking": "throughputPerReplica",
  "governance.dq_check": "throughputPerReplica",
  "batch.spark": "throughputPerExecutor",
};

/** Patches that apply a USL fit to a component (per-instance throughput + contention/coherency). */
export function uslPatches(arch: ResolvedArchitecture, componentId: string, fit: UslFit): SpecPatch[] {
  const c = arch.byId.get(componentId);
  if (!c) throw new Error(`Unknown component "${componentId}"`);
  const param = PER_INSTANCE_PARAM[c.typeId];
  if (!param) throw new Error(`${c.typeId} has no per-instance throughput parameter to calibrate`);
  const patches: SpecPatch[] = [{ op: "setParam", component: componentId, param, value: { value: Number(fit.lambda1.toFixed(3)), calibrated: true } }];
  if (c.type.params.some((p) => p.key === "uslSigma")) patches.push({ op: "setParam", component: componentId, param: "uslSigma", value: Number(fit.sigma.toFixed(5)) });
  if (c.type.params.some((p) => p.key === "uslKappa")) patches.push({ op: "setParam", component: componentId, param: "uslKappa", value: Number(fit.kappa.toFixed(6)) });
  return patches;
}

// ------------------------------------------------------------------ single observation

export interface Observation {
  /** Records/s observed. */
  throughput?: number;
  /** Utilisation (0..1) at that throughput, e.g. CPU. */
  utilization?: number;
  /** Observed monthly cost in the spec currency. */
  monthlyCost?: number;
}

/** One production data point → calibrated capacity (USL-aware) and cost factor. */
export function calibrateFromObservation(arch: ResolvedArchitecture, componentId: string, obs: Observation): { patches: SpecPatch[]; notes: string[] } {
  const c = arch.byId.get(componentId);
  if (!c) throw new Error(`Unknown component "${componentId}"`);
  const patches: SpecPatch[] = [];
  const notes: string[] = [];
  if (obs.throughput && obs.utilization && obs.utilization > 0) {
    const param = PER_INSTANCE_PARAM[c.typeId];
    if (param) {
      const knob = capacityKnob(c);
      const n = knob ? num(c.params, knob.key, 1) : 1;
      const scale = usl(n, num(c.params, "uslSigma", 0), num(c.params, "uslKappa", 0));
      const capacity = obs.throughput / obs.utilization;
      const per = capacity / Math.max(1e-9, scale);
      patches.push({ op: "setParam", component: componentId, param, value: { value: Number(per.toFixed(3)), calibrated: true } });
      notes.push(`${componentId}.${param} = ${per.toFixed(1)}/s (capacity ${capacity.toFixed(0)}/s at ${n} instances, USL factor ${scale.toFixed(2)})`);
    } else notes.push(`${c.typeId}: no per-instance throughput parameter; capacity not calibrated`);
  }
  if (obs.monthlyCost !== undefined) {
    const predicted = analyze(arch, { load: "avg" }).costByComponent[componentId] / Math.max(1e-9, num(c.params, "costFactor", 1));
    if (predicted > 0) {
      const factor = obs.monthlyCost / predicted;
      patches.push({ op: "setParam", component: componentId, param: "costFactor", value: Number(factor.toFixed(3)) });
      notes.push(`${componentId}.costFactor = ${factor.toFixed(2)} (observed ${obs.monthlyCost.toFixed(0)} vs modelled ${predicted.toFixed(0)}/month)`);
    }
  }
  return { patches, notes };
}

// ------------------------------------------------------------------ backtest

export interface BacktestMetric {
  component: string;
  metric: string;
  points: number;
  mape: number;
  bias: number;
}

export interface BacktestResult {
  horizon: number;
  metrics: BacktestMetric[];
  overallMape: number;
  accuracy: number;
  summary: string;
}

/**
 * Replays observed source rates through the twin and compares simulated vs observed metrics.
 * CSV columns: timestamp (seconds or ISO-8601), component, metric, value.
 * metric ∈ rate (source input, records/s) | throughput (records/s out) | backlog (records) | lag_seconds.
 */
export function backtest(arch: ResolvedArchitecture, csv: string): BacktestResult {
  const rows = parseCsv(csv);
  if (rows.length === 0) throw new Error("Empty metrics file");
  const t0Raw = rows[0].timestamp;
  const t0 = /^-?\d+(\.\d+)?$/.test(t0Raw) ? 0 : Date.parse(t0Raw) / 1000;
  const parsed = rows.map((r) => ({ t: toSeconds(r.timestamp, t0), component: r.component, metric: r.metric, value: Number(r.value) }));
  const sourceRates: Record<string, Array<[number, number]>> = {};
  const observed = new Map<string, Array<{ t: number; v: number }>>();
  let horizon = 0;
  for (const r of parsed) {
    horizon = Math.max(horizon, r.t);
    if (r.metric === "rate") (sourceRates[r.component] ??= []).push([r.t, r.value]);
    else {
      const key = `${r.component}|${r.metric}`;
      const list = observed.get(key) ?? [];
      list.push({ t: r.t, v: r.value });
      observed.set(key, list);
    }
  }
  for (const s of Object.values(sourceRates)) s.sort((a, b) => a[0] - b[0]);
  const sim = simulate(arch, { horizon: Math.max(600, horizon), sourceRates, deterministic: true, maxSeriesPoints: 2000 });
  const metrics: BacktestMetric[] = [];
  for (const [key, obs] of observed) {
    const [component, metric] = key.split("|");
    const series = sim.series.nodes[component];
    if (!series) continue;
    const pick = metric === "throughput" ? series.outRate : metric === "backlog" ? series.backlog : metric === "lag_seconds" ? series.lag : undefined;
    if (!pick) continue;
    let apeSum = 0;
    let biasSum = 0;
    let n = 0;
    for (const o of obs) {
      const idx = nearestIndex(sim.series.t, o.t);
      if (idx < 0) continue;
      const v = pick[idx];
      const denom = Math.max(Math.abs(o.v), 1e-9);
      if (Math.abs(o.v) < 1e-6 && Math.abs(v) < 1e-6) {
        n++;
        continue;
      }
      apeSum += Math.min(2, Math.abs(v - o.v) / Math.max(denom, Math.abs(v) * 0.5));
      biasSum += (v - o.v) / Math.max(denom, 1e-9);
      n++;
    }
    if (n > 0) metrics.push({ component, metric, points: n, mape: apeSum / n, bias: biasSum / n });
  }
  const overallMape = metrics.length ? metrics.reduce((s, m) => s + m.mape * m.points, 0) / metrics.reduce((s, m) => s + m.points, 0) : NaN;
  const accuracy = Number.isFinite(overallMape) ? Math.max(0, 1 - overallMape) : 0;
  const worst = metrics.slice().sort((a, b) => b.mape - a.mape)[0];
  const summary = metrics.length
    ? `Twin accuracy ${(accuracy * 100).toFixed(1)}% over ${metrics.length} metric(s)${worst ? `; least accurate: ${worst.component}.${worst.metric} (${(worst.mape * 100).toFixed(0)}% error, bias ${worst.bias >= 0 ? "+" : ""}${(worst.bias * 100).toFixed(0)}%)` : ""}.`
    : "No comparable metrics found (expected throughput, backlog or lag_seconds for known components).";
  return { horizon, metrics, overallMape, accuracy, summary };
}

function nearestIndex(ts: number[], t: number): number {
  if (ts.length === 0) return -1;
  let lo = 0;
  let hi = ts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(ts[lo - 1] - t) < Math.abs(ts[lo] - t)) return lo - 1;
  return lo;
}

// ------------------------------------------------------------------ FOCUS billing

const SERVICE_HINTS: Array<[RegExp, string[]]> = [
  [/kafka|msk|confluent|redpanda/i, ["stream.kafka"]],
  [/kinesis data streams|kinesis streams/i, ["stream.kinesis"]],
  [/firehose/i, ["ingest.firehose"]],
  [/pub\/?sub/i, ["stream.pubsub"]],
  [/simple queue|sqs/i, ["queue.sqs"]],
  [/lambda|cloud functions/i, ["compute.lambda"]],
  [/flink|kinesis analytics/i, ["compute.flink"]],
  [/simple storage|s3|cloud storage/i, ["storage.s3", "storage.iceberg"]],
  [/rds|aurora|cloud sql/i, ["storage.postgres"]],
  [/elasticache|memorystore/i, ["storage.redis"]],
  [/snowflake/i, ["warehouse.snowflake"]],
  [/bigquery/i, ["warehouse.bigquery"]],
  [/databricks/i, ["warehouse.databricks_sql", "batch.spark"]],
  [/elastic mapreduce|emr|glue|dataproc/i, ["batch.spark", "compute.spark_streaming"]],
  [/airflow|mwaa|composer/i, ["orchestrator.airflow"]],
  [/fargate|elastic container|kubernetes|eks|gke/i, ["compute.k8s_service"]],
];

export interface CostCalibration {
  components: Array<{ component: string; observed: number; modelled: number; factor: number; matchedBy: string }>;
  unmatched: Array<{ service: string; resource: string; cost: number }>;
  patches: SpecPatch[];
  observedTotal: number;
  modelledTotal: number;
  summary: string;
}

/** Calibrates per-component cost factors from a FOCUS cost-and-usage export (CSV). */
export function calibrateCostFromFocus(arch: ResolvedArchitecture, csv: string): CostCalibration {
  const rows = parseCsv(csv);
  if (rows.length === 0) throw new Error("Empty FOCUS file");
  let minStart = Infinity;
  let maxEnd = -Infinity;
  const perComponent = new Map<string, { cost: number; by: string }>();
  const unmatched: CostCalibration["unmatched"] = [];
  const costCol = ["BilledCost", "EffectiveCost", "billed_cost", "cost"].find((k) => k in rows[0]);
  if (!costCol) throw new Error("FOCUS file needs a BilledCost (or EffectiveCost) column");
  for (const r of rows) {
    const cost = Number(r[costCol]);
    if (!Number.isFinite(cost)) continue;
    const s = Date.parse(r.ChargePeriodStart ?? "");
    const e = Date.parse(r.ChargePeriodEnd ?? "");
    if (!Number.isNaN(s)) minStart = Math.min(minStart, s);
    if (!Number.isNaN(e)) maxEnd = Math.max(maxEnd, e);
    const resource = r.ResourceId ?? r.ResourceName ?? "";
    const service = r.ServiceName ?? r.ServiceCategory ?? "";
    let match = arch.components.find((c) => c.resourceIds.some((id) => id && (resource === id || resource.includes(id))));
    let by = "resource id";
    if (!match && r["x_preflight_component"]) {
      match = arch.byId.get(r["x_preflight_component"]);
      by = "tag";
    }
    if (!match) {
      const hint = SERVICE_HINTS.find(([re]) => re.test(service));
      const candidates = hint ? arch.components.filter((c) => hint[1].includes(c.typeId)) : [];
      if (candidates.length === 1) {
        match = candidates[0];
        by = "service name";
      }
    }
    if (!match) {
      unmatched.push({ service, resource, cost });
      continue;
    }
    const cur = perComponent.get(match.id) ?? { cost: 0, by };
    cur.cost += cost;
    perComponent.set(match.id, cur);
  }
  const spanHours = Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd > minStart ? (maxEnd - minStart) / 3.6e6 : 730;
  const toMonth = 730 / spanHours;
  const modelled = analyze(arch, { load: "avg" }).costByComponent;
  const components: CostCalibration["components"] = [];
  const patches: SpecPatch[] = [];
  for (const [id, v] of perComponent) {
    const c = arch.byId.get(id)!;
    const observed = v.cost * toMonth * arch.settings.fx;
    const base = (modelled[id] ?? 0) / Math.max(1e-9, num(c.params, "costFactor", 1));
    const factor = base > 0 ? observed / base : 1;
    components.push({ component: id, observed, modelled: modelled[id] ?? 0, factor, matchedBy: v.by });
    if (base > 0) patches.push({ op: "setParam", component: id, param: "costFactor", value: Number(factor.toFixed(3)) });
  }
  const observedTotal = components.reduce((s, c) => s + c.observed, 0);
  const modelledTotal = components.reduce((s, c) => s + c.modelled, 0);
  const summary = `Matched ${components.length} component(s): observed ${observedTotal.toFixed(0)} vs modelled ${modelledTotal.toFixed(0)} ${arch.settings.currency}/month (${modelledTotal > 0 ? ((observedTotal / modelledTotal - 1) * 100).toFixed(0) : "n/a"}%). ${unmatched.length} line item(s) unmatched.`;
  return { components, unmatched: unmatched.slice(0, 50), patches, observedTotal, modelledTotal, summary };
}
