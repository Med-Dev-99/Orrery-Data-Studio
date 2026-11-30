/**
 * Interval cohorts: the unit of data flowing through the simulator.
 *
 * A cohort is a group of records that arrived uniformly over [a, a+s] at the current component and were
 * born (created at their source) uniformly over [b0, b1]. Records keep FIFO order, so a cohort's
 * per-record delay is linear across it. This gives exact fluid-queue delays at any tick size without
 * simulating individual events, and real latency distributions at the end of the pipeline.
 * mm/mv accumulate the mean and variance of sub-tick (micro) delays added along the way.
 */
export interface Cohort {
  origin: number;
  n: number;
  bytes: number;
  a: number;
  s: number;
  b0: number;
  b1: number;
  mm: number;
  mv: number;
  /** Delivery attempt (retries after timeouts). */
  attempt: number;
  /** Written by a batch job: durable, never dropped on overflow. */
  durable: boolean;
}

export function makeCohort(origin: number, n: number, bytes: number, a: number, s: number, b0: number, b1: number): Cohort {
  return { origin, n, bytes, a, s, b0, b1, mm: 0, mv: 0, attempt: 0, durable: false };
}

/** Splits a cohort at fraction f: returns [head, tail]. */
export function splitCohort(c: Cohort, f: number): [Cohort, Cohort] {
  const fr = Math.min(1, Math.max(0, f));
  const bMid = c.b0 + (c.b1 - c.b0) * fr;
  const head: Cohort = { ...c, n: c.n * fr, bytes: c.bytes * fr, s: c.s * fr, b1: bMid };
  const tail: Cohort = { ...c, n: c.n * (1 - fr), bytes: c.bytes * (1 - fr), a: c.a + c.s * fr, s: c.s * (1 - fr), b0: bMid };
  return [head, tail];
}

export function scaleCohort(c: Cohort, records: number, sizeFactor = 1): Cohort {
  const perRecord = c.n > 0 ? c.bytes / c.n : 0;
  return { ...c, n: records, bytes: records * perRecord * sizeFactor };
}

/** FIFO of cohorts with O(1) push/shift and running totals. */
export class Fifo {
  private items: Cohort[] = [];
  private head = 0;
  records = 0;
  bytes = 0;

  get length(): number {
    return this.items.length - this.head;
  }

  push(c: Cohort): void {
    if (!(c.n > 1e-12)) return;
    this.items.push(c);
    this.records += c.n;
    this.bytes += c.bytes;
  }

  /** Inserts keeping arrival order (new cohorts usually go to the tail). */
  pushOrdered(c: Cohort): void {
    if (!(c.n > 1e-12)) return;
    let i = this.items.length;
    while (i > this.head && this.items[i - 1].a > c.a) i--;
    this.items.splice(i, 0, c);
    this.records += c.n;
    this.bytes += c.bytes;
  }

  unshift(c: Cohort): void {
    if (!(c.n > 1e-12)) return;
    if (this.head > 0) this.items[--this.head] = c;
    else this.items.unshift(c);
    this.records += c.n;
    this.bytes += c.bytes;
  }

  peek(): Cohort | undefined {
    return this.head < this.items.length ? this.items[this.head] : undefined;
  }

  shift(): Cohort | undefined {
    if (this.head >= this.items.length) return undefined;
    const c = this.items[this.head];
    this.items[this.head] = undefined as unknown as Cohort;
    this.head++;
    this.records -= c.n;
    this.bytes -= c.bytes;
    if (this.head > 256 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    if (this.length === 0) {
      this.records = 0;
      this.bytes = 0;
    }
    return c;
  }

  /** Splits the head cohort, removing and returning its first fraction f. */
  takeHeadFraction(f: number): Cohort | undefined {
    const c = this.peek();
    if (!c) return undefined;
    if (f >= 1 - 1e-12) return this.shift();
    const [head, tail] = splitCohort(c, f);
    this.items[this.head] = tail;
    this.records -= head.n;
    this.bytes -= head.bytes;
    return head;
  }

  oldestArrival(): number | undefined {
    return this.peek()?.a;
  }

  /** Removes cohorts (or parts) that arrived before `cutoff`. Returns removed totals. */
  evictArrivedBefore(cutoff: number): { records: number; bytes: number } {
    let records = 0;
    let bytes = 0;
    for (;;) {
      const c = this.peek();
      if (!c || c.a >= cutoff) break;
      if (c.a + c.s <= cutoff || c.s <= 0) {
        this.shift();
        records += c.n;
        bytes += c.bytes;
      } else {
        const part = this.takeHeadFraction((cutoff - c.a) / c.s)!;
        records += part.n;
        bytes += part.bytes;
        break;
      }
    }
    return { records, bytes };
  }

  /** Drops the oldest records first (used for bounded buffers that overwrite). */
  dropOldest(records: number): { records: number; bytes: number } {
    let left = records;
    let dropped = 0;
    let bytes = 0;
    while (left > 1e-9) {
      const c = this.peek();
      if (!c) break;
      if (c.durable) break;
      if (c.n <= left) {
        this.shift();
        left -= c.n;
        dropped += c.n;
        bytes += c.bytes;
      } else {
        const part = this.takeHeadFraction(left / c.n)!;
        dropped += part.n;
        bytes += part.bytes;
        left = 0;
      }
    }
    return { records: dropped, bytes };
  }

  /** Takes all cohorts that arrived at or before t (splitting the one straddling t). */
  takeArrivedBy(t: number): Cohort[] {
    const out: Cohort[] = [];
    for (;;) {
      const c = this.peek();
      if (!c || c.a > t) break;
      if (c.s <= 0 || c.a + c.s <= t) out.push(this.shift()!);
      else {
        out.push(this.takeHeadFraction((t - c.a) / c.s)!);
        break;
      }
    }
    return out;
  }

  drain(): Cohort[] {
    const out: Cohort[] = [];
    let c: Cohort | undefined;
    while ((c = this.shift())) out.push(c);
    return out;
  }

  *[Symbol.iterator](): IterableIterator<Cohort> {
    for (let i = this.head; i < this.items.length; i++) yield this.items[i];
  }
}

export interface ServeResult {
  served: number;
  bytes: number;
  busyUntil: number;
}

/**
 * Serves a FIFO with a fluid server of rate mu (records/s) during [t, T], at most maxRecords records.
 * Served pieces are passed to `emit` with their *exit* interval stored in (a, s).
 */
export function serve(fifo: Fifo, mu: number, maxRecords: number, t: number, T: number, busyUntil: number, emit: (c: Cohort) => void): ServeResult {
  let tau = Math.max(t, busyUntil);
  let served = 0;
  let bytes = 0;
  if (!(mu > 0) || !(maxRecords > 0)) return { served, bytes, busyUntil: tau };
  const EPS = 1e-9;
  while (served < maxRecords - EPS && tau < T - EPS) {
    const c = fifo.peek();
    if (!c) break;
    const start = Math.max(tau, c.a);
    if (start >= T - EPS) break;
    const work = c.n / mu;
    const fTime = work > 0 ? Math.min(1, (T - start) / work) : 1;
    const fArr = c.s > 0 ? Math.min(1, (T - c.a) / c.s) : 1;
    const fCap = Math.min(1, (maxRecords - served) / c.n);
    const fr = Math.min(fTime, fArr, fCap);
    if (fr <= 1e-12) break;
    const piece = fr >= 1 - 1e-12 ? fifo.shift()! : fifo.takeHeadFraction(fr)!;
    served += piece.n;
    bytes += piece.bytes;
    const pw = piece.n / mu;
    const st = Math.max(tau, piece.a);
    const c0 = st - piece.a; // delay of the first record
    const d = pw - piece.s; // delay slope across the piece
    if (d < 0 && c0 <= EPS) {
      // Server keeps up: records leave as they arrive.
      emit(piece);
      tau = Math.max(tau, piece.a + piece.s);
    } else if (d < 0 && c0 < -d) {
      // Starts behind, catches up part-way: split at the catch-up point.
      const g0 = c0 / -d;
      const [delayed, rest] = splitCohort(piece, g0);
      delayed.a = st;
      delayed.s = delayed.n / mu;
      emit(delayed);
      emit(rest);
      tau = piece.a + piece.s;
    } else {
      // Behind for the whole piece: exits at rate mu.
      piece.a = st;
      piece.s = pw;
      emit(piece);
      tau = st + pw;
    }
    if (fr < 1 - 1e-12) break;
  }
  return { served, bytes, busyUntil: tau };
}
