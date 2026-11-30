/**
 * Queueing theory primitives used by both the instant analytic tier and the simulator's micro layer.
 *
 *  - Erlang B/C via the numerically stable recursion (works for thousands of servers).
 *  - G/G/c waiting time via the Allen-Cunneen approximation: Wq(G/G/c) ≈ Wq(M/M/c) * (ca² + cs²) / 2.
 *    Conditional on waiting, the wait is exponential; the result is exact for M/M/c (ca² = cs² = 1).
 *  - Gamma moment matching to turn (mean, variance) of a sum of delays into percentiles.
 */

export function erlangB(servers: number, offered: number): number {
  const c = Math.max(1, Math.round(servers));
  if (offered <= 0) return 0;
  let b = 1;
  for (let k = 1; k <= c; k++) b = (offered * b) / (k + offered * b);
  return b;
}

/** Probability that an arrival has to wait in M/M/c with `offered` Erlangs of load. */
export function erlangC(servers: number, offered: number): number {
  const c = Math.max(1, Math.round(servers));
  if (offered <= 0) return 0;
  if (offered >= c) return 1;
  if (c > 200_000) {
    // Halfin-Whitt approximation for huge server pools.
    const beta = (c - offered) / Math.sqrt(offered);
    const phi = Math.exp(-(beta * beta) / 2) / Math.sqrt(2 * Math.PI);
    const Phi = normalCdf(beta);
    return 1 / (1 + (beta * Phi) / Math.max(phi, 1e-300));
  }
  const b = erlangB(c, offered);
  const rho = offered / c;
  return b / (1 - rho * (1 - b));
}

export interface WaitDistribution {
  /** Probability of waiting at all. */
  pWait: number;
  /** Rate of the exponential conditional wait (1/s). */
  rate: number;
  mean: number;
  variance: number;
  /** Utilisation used (capped). */
  rho: number;
}

/**
 * G/G/c queue wait (Allen-Cunneen). `lambda` is jobs/s, `serviceTime` seconds per job per server.
 * Utilisation is capped at `rhoCap`: beyond that the macro (fluid) layer models the growing backlog.
 */
export function ggcWait(lambda: number, servers: number, serviceTime: number, ca2 = 1, cs2 = 1, rhoCap = 0.98): WaitDistribution {
  const zero = { pWait: 0, rate: Infinity, mean: 0, variance: 0, rho: 0 };
  if (!(lambda > 0) || !(serviceTime > 0) || !(servers > 0)) return zero;
  const c = Math.max(1, Math.round(servers));
  let offered = lambda * serviceTime;
  const rhoRaw = offered / c;
  if (rhoRaw > rhoCap) offered = rhoCap * c;
  const lam = offered / serviceTime;
  const pWait = erlangC(c, offered);
  const k = Math.max(0.05, (ca2 + cs2) / 2);
  const rate = (c / serviceTime - lam) / k;
  if (!(rate > 0)) return { ...zero, rho: rhoRaw };
  const mean = pWait / rate;
  const variance = Math.max(0, (2 * pWait) / (rate * rate) - mean * mean);
  return { pWait, rate, mean, variance, rho: Math.min(rhoRaw, 10) };
}

/** Kingman's formula for G/G/1 (kept for documentation/tests). */
export function kingmanWait(lambda: number, serviceTime: number, ca2 = 1, cs2 = 1): number {
  const rho = lambda * serviceTime;
  if (rho >= 1) return Infinity;
  return (rho / (1 - rho)) * ((ca2 + cs2) / 2) * serviceTime;
}

// ------------------------------------------------------------------ distributions

export function normalCdf(x: number): number {
  // Abramowitz-Stegun 7.1.26 via erf
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

function lnGamma(z: number): number {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Regularized lower incomplete gamma P(a, x). */
export function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (a <= 0) return 1;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let del = sum;
    let ap = a;
    for (let n = 0; n < 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    return Math.min(1, sum * Math.exp(-x + a * Math.log(x) - gln));
  }
  // continued fraction for Q(a, x)
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return Math.max(0, 1 - Math.exp(-x + a * Math.log(x) - gln) * h);
}

/** P(X ≤ x) for a gamma distribution matched to (mean, variance). Degenerate → step. */
export function gammaCdfMoments(x: number, mean: number, variance: number): number {
  if (mean <= 0) return x >= 0 ? 1 : 0;
  if (variance <= mean * mean * 1e-10) return x >= mean ? 1 : 0;
  const shape = (mean * mean) / variance;
  const scale = variance / mean;
  return gammaP(shape, x / scale);
}

/** Quantile of a gamma distribution matched to (mean, variance). */
export function gammaQuantileMoments(q: number, mean: number, variance: number): number {
  if (mean <= 0) return 0;
  if (variance <= mean * mean * 1e-10) return mean;
  const sd = Math.sqrt(variance);
  let lo = 0;
  let hi = mean + 60 * sd;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (gammaCdfMoments(mid, mean, variance) < q) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Moments of a uniform wait in [0, w] (batching windows, micro-batch triggers). */
export function uniformMoments(w: number): { mean: number; variance: number } {
  if (!(w > 0)) return { mean: 0, variance: 0 };
  return { mean: w / 2, variance: (w * w) / 12 };
}
