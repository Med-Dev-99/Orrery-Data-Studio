/**
 * Log-bucketed histogram for latency-like values (seconds). 40 buckets per decade from 10µs to 10^7 s:
 * ~6% relative resolution, mergeable across Monte Carlo runs, small enough to ship to a browser.
 */
const MIN = 1e-5;
const DECADES = 12;
const PER_DECADE = 40;
const BUCKETS = DECADES * PER_DECADE;

export interface HistogramJSON {
  counts: number[];
  zero: number;
  total: number;
  sum: number;
  max: number;
}

export class Histogram {
  counts = new Float64Array(BUCKETS);
  zero = 0;
  total = 0;
  sum = 0;
  max = 0;

  add(value: number, weight = 1): void {
    if (!(weight > 0) || !Number.isFinite(value)) return;
    this.total += weight;
    this.sum += value * weight;
    if (value > this.max) this.max = value;
    if (value < MIN) {
      this.zero += weight;
      return;
    }
    const idx = Math.min(BUCKETS - 1, Math.floor(Math.log10(value / MIN) * PER_DECADE));
    this.counts[idx] += weight;
  }

  merge(other: Histogram): void {
    for (let i = 0; i < BUCKETS; i++) this.counts[i] += other.counts[i];
    this.zero += other.zero;
    this.total += other.total;
    this.sum += other.sum;
    this.max = Math.max(this.max, other.max);
  }

  mean(): number {
    return this.total > 0 ? this.sum / this.total : 0;
  }

  quantile(q: number): number {
    if (this.total <= 0) return 0;
    const target = Math.min(1, Math.max(0, q)) * this.total;
    let acc = this.zero;
    if (acc >= target) return 0;
    for (let i = 0; i < BUCKETS; i++) {
      const c = this.counts[i];
      if (c <= 0) continue;
      if (acc + c >= target) {
        const frac = (target - acc) / c;
        const lo = MIN * Math.pow(10, i / PER_DECADE);
        const hi = MIN * Math.pow(10, (i + 1) / PER_DECADE);
        return Math.min(this.max, lo * Math.pow(hi / lo, frac));
      }
      acc += c;
    }
    return this.max;
  }

  /** Fraction of the mass above a threshold. */
  exceedance(threshold: number): number {
    if (this.total <= 0) return 0;
    if (threshold < MIN) return (this.total - this.zero) / this.total;
    const idx = Math.floor(Math.log10(threshold / MIN) * PER_DECADE);
    let above = 0;
    for (let i = Math.max(0, idx + 1); i < BUCKETS; i++) above += this.counts[i];
    if (idx >= 0 && idx < BUCKETS) {
      const lo = MIN * Math.pow(10, idx / PER_DECADE);
      const hi = MIN * Math.pow(10, (idx + 1) / PER_DECADE);
      above += this.counts[idx] * (1 - Math.log(threshold / lo) / Math.log(hi / lo));
    }
    return above / this.total;
  }

  /** Points for plotting a CDF: [value, cumulative fraction]. */
  cdf(points = 60): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    if (this.total <= 0) return out;
    for (let i = 1; i <= points; i++) {
      const q = i / points;
      out.push([this.quantile(Math.min(0.9999, q)), q]);
    }
    return out;
  }

  toJSON(): HistogramJSON {
    return { counts: Array.from(this.counts), zero: this.zero, total: this.total, sum: this.sum, max: this.max };
  }

  static fromJSON(j: HistogramJSON): Histogram {
    const h = new Histogram();
    h.counts = Float64Array.from(j.counts);
    h.zero = j.zero;
    h.total = j.total;
    h.sum = j.sum;
    h.max = j.max;
    return h;
  }
}
