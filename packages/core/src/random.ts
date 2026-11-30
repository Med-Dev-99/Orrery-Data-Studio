/**
 * Deterministic, seedable randomness. Every simulation run is reproducible from (spec, scenario, seed).
 */

export type Rng = () => number;

/** sfc32-style PRNG seeded through splitmix32: fast, good statistical quality, 32-bit state words. */
export function createRng(seed: number): Rng {
  let s = seed >>> 0 || 0x9e3779b9;
  const split = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split();
  let b = split();
  let c = split();
  let d = split();
  const next = () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}

/** Derives an independent child seed (e.g. one per Monte Carlo run). */
export function deriveSeed(seed: number, salt: number | string): number {
  let h = 2166136261 ^ (seed >>> 0);
  const str = String(salt);
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return h >>> 0;
}

export function uniform(rng: Rng, lo = 0, hi = 1): number {
  return lo + (hi - lo) * rng();
}

/** Standard normal via Box-Muller (one value per call; the pair's second value is discarded for simplicity). */
export function normal(rng: Rng, mean = 0, sd = 1): number {
  let u = 0;
  while (u <= 1e-12) u = rng();
  const v = rng();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Lognormal parameterised by its arithmetic mean and coefficient of variation. */
export function lognormalMeanCv(rng: Rng, mean: number, cv: number): number {
  if (mean <= 0) return 0;
  if (cv <= 0) return mean;
  const sigma2 = Math.log(1 + cv * cv);
  const mu = Math.log(mean) - sigma2 / 2;
  return Math.exp(normal(rng, mu, Math.sqrt(sigma2)));
}

export function exponential(rng: Rng, rate: number): number {
  if (rate <= 0) return Infinity;
  let u = 0;
  while (u <= 1e-15) u = rng();
  return -Math.log(u) / rate;
}

/** Marsaglia-Tsang gamma sampler (shape k, scale theta). */
export function gamma(rng: Rng, shape: number, scale: number): number {
  if (shape <= 0 || scale <= 0) return 0;
  if (shape < 1) {
    const u = rng();
    return gamma(rng, shape + 1, scale) * Math.pow(Math.max(u, 1e-15), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = normal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v * scale;
    if (Math.log(Math.max(u, 1e-300)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v * scale;
  }
}

/** Gamma distribution matched to a mean and variance (used for composed latency distributions). */
export function gammaMeanVar(rng: Rng, mean: number, variance: number): number {
  if (mean <= 0) return 0;
  if (variance <= 1e-18) return mean;
  const shape = (mean * mean) / variance;
  const scale = variance / mean;
  return gamma(rng, shape, scale);
}

/**
 * Poisson-like count with optional over-dispersion. For large means a normal approximation is used.
 * `dispersion` = variance / mean (1 = Poisson). Values > 1 model bursty arrivals (negative binomial).
 */
export function count(rng: Rng, mean: number, dispersion = 1): number {
  if (mean <= 0) return 0;
  if (dispersion > 1.0001) {
    // Negative binomial as a gamma-Poisson mixture: variance = mean * dispersion.
    const r = mean / (dispersion - 1);
    const lambda = gamma(rng, r, mean / r);
    return count(rng, lambda, 1);
  }
  if (mean < 30) {
    const l = Math.exp(-mean);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= rng();
    } while (p > l);
    return k - 1;
  }
  return Math.max(0, Math.round(normal(rng, mean, Math.sqrt(mean))));
}

/** Triangular distribution (low, mode, high). */
export function triangular(rng: Rng, low: number, mode: number, high: number): number {
  if (high <= low) return mode;
  const u = rng();
  const f = (mode - low) / (high - low);
  if (u < f) return low + Math.sqrt(u * (high - low) * (mode - low));
  return high - Math.sqrt((1 - u) * (high - low) * (high - mode));
}

const harmonicCache = new Map<string, number>();

/** Generalised harmonic number H(n, s) = sum_{k=1..n} k^-s, exact up to 1e5 terms then Euler-Maclaurin tail. Memoised. */
export function harmonic(n: number, s: number): number {
  if (n <= 0) return 0;
  const key = `${n}|${s}`;
  const hit = harmonicCache.get(key);
  if (hit !== undefined) return hit;
  const v = harmonicUncached(n, s);
  if (harmonicCache.size > 10_000) harmonicCache.clear();
  harmonicCache.set(key, v);
  return v;
}

function harmonicUncached(n: number, s: number): number {
  const exactLimit = Math.min(n, 100_000);
  let sum = 0;
  for (let k = 1; k <= exactLimit; k++) sum += Math.pow(k, -s);
  if (n > exactLimit) {
    const a = exactLimit;
    const b = n;
    // integral_a^b x^-s dx + endpoint corrections
    const integral = Math.abs(s - 1) < 1e-9 ? Math.log(b / a) : (Math.pow(b, 1 - s) - Math.pow(a, 1 - s)) / (1 - s);
    sum += integral + (Math.pow(b, -s) - Math.pow(a, -s)) / 2;
  }
  return sum;
}

/**
 * Share of traffic landing on the hottest partition when keys follow a Zipf(skew) distribution over
 * `keys` distinct keys hashed onto `partitions` partitions. skew = 0 means uniform keys.
 */
export function hotPartitionShare(keys: number, skew: number, partitions: number): number {
  const p = Math.max(1, Math.floor(partitions));
  if (p === 1) return 1;
  const k = Math.max(1, Math.floor(keys));
  if (skew <= 0 || k <= 1) return Math.max(1 / p, k < p ? 1 / k : 1 / p);
  const top = 1 / harmonic(k, skew);
  // The partition holding the top key also receives its fair share of the remaining keys.
  const share = top + (1 - top) / p;
  // With fewer keys than partitions, some partitions are empty and the rest share more.
  const fair = k < p ? 1 / k : 1 / p;
  return Math.min(1, Math.max(fair, share));
}
