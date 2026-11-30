import { num, str } from "../catalog/common";
import type { ResolvedComponent, ResolvedScenario, ResolvedSpike, ResolvedTraffic, TrafficProfile } from "../spec/types";

/** Day 0 of the simulation is a Monday at 00:00. */
const DAY = 86400;

function hourOf(t: number): number {
  return ((t % DAY) + DAY) % DAY / 3600;
}

function dayIndex(t: number): number {
  return Math.floor(t / DAY) % 7;
}

function wrapHours(h: number): number {
  let d = h % 24;
  if (d > 12) d -= 24;
  if (d < -12) d += 24;
  return d;
}

/** Diurnal curve with daily mean 1 and maximum `peakToAvg` at `peakHour`. */
export function diurnal(t: number, peakToAvg = 1.8, peakHour = 20): number {
  const P = Math.max(1, peakToAvg);
  const h = hourOf(t);
  if (P <= 1.9) return 1 + (P - 1) * Math.cos((2 * Math.PI * (h - peakHour)) / 24);
  // Peaky days: floor + gaussian bump, normalised to mean 1.
  const floor = 0.1;
  const c = P - floor;
  const sigma = Math.max(0.5, ((1 - floor) * 24) / (c * Math.sqrt(2 * Math.PI)));
  const d = wrapHours(h - peakHour);
  return floor + c * Math.exp(-(d * d) / (2 * sigma * sigma));
}

function plateau(h: number, start: number, end: number, ramp = 1): number {
  if (h <= start - ramp || h >= end + ramp) return 0;
  if (h >= start && h <= end) return 1;
  if (h < start) return (h - (start - ramp)) / ramp;
  return ((end + ramp) - h) / ramp;
}

function businessRaw(t: number): number {
  const h = hourOf(t);
  const weekend = dayIndex(t) >= 5;
  if (weekend) return 0.15 + 0.15 * plateau(h, 10, 17, 2);
  const work = plateau(h, 8.5, 18.5, 1.5);
  const afternoonBump = 0.15 * Math.exp(-((h - 14.5) ** 2) / 4);
  return 0.12 + 0.88 * work + afternoonBump * work;
}

let businessNorm: { mean: number; peak: number } | undefined;
function businessStats(): { mean: number; peak: number } {
  if (!businessNorm) {
    let sum = 0;
    let peak = 0;
    let n = 0;
    for (let t = 0; t < 7 * DAY; t += 300) {
      const v = businessRaw(t);
      sum += v;
      peak = Math.max(peak, v);
      n++;
    }
    businessNorm = { mean: sum / n, peak };
  }
  return businessNorm;
}

/** Weekday office-hours shape with weekly mean 1; `peakToAvg` stretches the contrast. */
export function businessHours(t: number, peakToAvg?: number): number {
  const { mean, peak } = businessStats();
  const base = businessRaw(t) / mean;
  const natural = peak / mean;
  if (!peakToAvg || peakToAvg <= 1) return base;
  const k = (peakToAvg - 1) / (natural - 1);
  return Math.max(0.02, 1 + (base - 1) * k);
}

export function weekly(t: number, peakToAvg = 1.8, peakHour = 20): number {
  const weekend = dayIndex(t) >= 5;
  const dayFactor = weekend ? 0.8 : 1.08; // (5*1.08 + 2*0.8)/7 = 1
  return diurnal(t, peakToAvg, peakHour) * dayFactor;
}

export function spikeFactor(spikes: ResolvedSpike[], t: number): number {
  let m = 1;
  for (const s of spikes) {
    const start = s.at;
    const end = s.at + s.duration;
    const ramp = Math.max(1, s.ramp);
    let shape = 0;
    if (t >= start && t < start + ramp) shape = (t - start) / ramp;
    else if (t >= start + ramp && t < end) shape = 1;
    else if (t >= end && t < end + ramp) shape = 1 - (t - end) / ramp;
    if (shape > 0) m *= 1 + (s.factor - 1) * shape;
  }
  return m;
}

function replay(series: Array<[number, number]>, t: number): number {
  if (series.length === 0) return 1;
  if (t <= series[0][0]) return series[0][1];
  for (let i = 1; i < series.length; i++) {
    const [t1, v1] = series[i];
    if (t <= t1) {
      const [t0, v0] = series[i - 1];
      return v0 + ((v1 - v0) * (t - t0)) / Math.max(1e-9, t1 - t0);
    }
  }
  return series[series.length - 1][1];
}

export interface EffectiveTraffic {
  profile: TrafficProfile;
  peakToAvg: number;
  peakHour: number;
  rampTo: number;
  multiplier: number;
  spikes: ResolvedSpike[];
  series?: Array<[number, number]>;
  burstiness: number;
}

/** Merges source params, scenario-wide traffic and per-source scenario overrides. */
export function effectiveTraffic(source: ResolvedComponent, scenario: ResolvedScenario): EffectiveTraffic {
  const g: ResolvedTraffic = scenario.traffic;
  const s: ResolvedTraffic | undefined = scenario.sourceTraffic[source.id];
  const p = source.params;
  return {
    profile: (s?.profile ?? g.profile ?? (str(p, "profile", "constant") as TrafficProfile)) || "constant",
    peakToAvg: s?.peakToAvg ?? g.peakToAvg ?? num(p, "peakToAvg", 1.8),
    peakHour: s?.peakHour ?? g.peakHour ?? num(p, "peakHour", 20),
    rampTo: s?.rampTo ?? g.rampTo ?? 1,
    multiplier: (g.multiplier ?? 1) * (s?.multiplier ?? 1),
    spikes: [...g.spikes, ...(s?.spikes ?? [])],
    series: s?.series ?? g.series,
    burstiness: s?.burstiness ?? g.burstiness ?? num(p, "burstiness", 0.1),
  };
}

/** Deterministic traffic multiplier at time t (no noise). */
export function trafficMultiplier(tr: EffectiveTraffic, t: number, horizon: number): number {
  let m: number;
  switch (tr.profile) {
    case "diurnal":
      m = diurnal(t, tr.peakToAvg, tr.peakHour);
      break;
    case "business_hours":
      m = businessHours(t, tr.peakToAvg);
      break;
    case "weekly":
      m = weekly(t, tr.peakToAvg, tr.peakHour);
      break;
    case "ramp":
      m = 1 + (tr.rampTo - 1) * Math.min(1, t / Math.max(1, horizon));
      break;
    case "replay":
      m = tr.series ? replay(tr.series, t) : 1;
      break;
    default:
      m = 1;
  }
  return Math.max(0, m * tr.multiplier * spikeFactor(tr.spikes, t));
}

/** Average and peak multiplier over the horizon (sampled every 5 minutes, at least one full day). */
export function trafficStats(tr: EffectiveTraffic, horizon: number): { avg: number; peak: number; peakAt: number } {
  const span = Math.max(horizon, tr.profile === "weekly" || tr.profile === "business_hours" ? 7 * DAY : DAY);
  let sum = 0;
  let n = 0;
  let peak = 0;
  let peakAt = 0;
  for (let t = 0; t < span; t += 300) {
    const v = trafficMultiplier(tr, t, horizon);
    sum += v;
    n++;
    if (v > peak) {
      peak = v;
      peakAt = t;
    }
  }
  return { avg: sum / Math.max(1, n), peak, peakAt };
}

/** Activity curve for query load (BI users). */
export function activityMultiplier(profile: string, t: number): number {
  if (profile === "business_hours") return businessHours(t);
  if (profile === "diurnal") return diurnal(t, 1.8, 14);
  return 1;
}
