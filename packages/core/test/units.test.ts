import { describe, expect, it } from "vitest";
import {
  erlangC,
  Fifo,
  formatDuration,
  ggcWait,
  hotPartitionShare,
  makeCohort,
  parseByteRate,
  parseDuration,
  parseFlowString,
  parseNumber,
  parseRate,
  parseSchedule,
  parseSize,
  parseTimeOfDay,
  serve,
  gammaQuantileMoments,
  Histogram,
  stat,
  wilson,
  nextRun,
  usl,
} from "../src/index";

describe("units", () => {
  it("parses numbers with magnitudes and percents", () => {
    expect(parseNumber("50k")).toBe(50_000);
    expect(parseNumber("2.5M")).toBe(2_500_000);
    expect(parseNumber("20%")).toBeCloseTo(0.2);
    expect(() => parseNumber("abc")).toThrow();
  });
  it("parses durations", () => {
    expect(parseDuration("250ms")).toBeCloseTo(0.25);
    expect(parseDuration("1h30m")).toBe(5400);
    expect(parseDuration("3d")).toBe(259200);
    expect(parseDuration(12)).toBe(12);
    expect(() => parseDuration("5 parsecs")).toThrow();
  });
  it("parses sizes, rates and byte rates", () => {
    expect(parseSize("1.2KB")).toBe(1200);
    expect(parseSize("2GiB")).toBe(2 * 1024 ** 3);
    expect(parseRate("50k/s")).toBe(50_000);
    expect(parseRate("3.6M/h")).toBe(1000);
    expect(parseRate("1200/min")).toBe(20);
    expect(parseRate("2k rps")).toBe(2000);
    expect(parseByteRate("100MB/s")).toBe(100e6);
    expect(parseTimeOfDay("06:30")).toBe(6.5 * 3600);
  });
  it("formats durations", () => {
    expect(formatDuration(0.25)).toBe("250ms");
    expect(formatDuration(5400)).toBe("1h30m");
  });
  it("parses flow chains and fan-outs", () => {
    expect(parseFlowString("a -> b -> c")).toEqual([
      { from: "a", port: "out", to: "b" },
      { from: "b", port: "out", to: "c" },
    ]);
    expect(parseFlowString("a.errors -> dlq, audit")).toEqual([
      { from: "a", port: "errors", to: "dlq" },
      { from: "a", port: "errors", to: "audit" },
    ]);
  });
  it("parses schedules", () => {
    expect(parseSchedule("0 2 * * *")).toMatchObject({ every: 86400, offset: 7200 });
    expect(parseSchedule("*/15 * * * *")).toMatchObject({ every: 900, offset: 0 });
    expect(parseSchedule("30 * * * *")).toMatchObject({ every: 3600, offset: 1800 });
    expect(parseSchedule("@hourly")).toMatchObject({ every: 3600 });
    expect(parseSchedule("every 6h at 01:00")).toMatchObject({ every: 21600, offset: 3600 });
    expect(parseSchedule("")).toBeUndefined();
    expect(nextRun({ every: 86400, offset: 7200, label: "" }, 0)).toBe(7200);
    expect(nextRun({ every: 86400, offset: 7200, label: "" }, 7300)).toBe(86400 + 7200);
  });
});

describe("queueing theory", () => {
  it("Erlang C matches known values", () => {
    expect(erlangC(1, 0.8)).toBeCloseTo(0.8, 6); // M/M/1: P(wait) = rho
    expect(erlangC(2, 1)).toBeCloseTo(1 / 3, 6);
    expect(erlangC(10, 8)).toBeCloseTo(0.4092, 3);
  });
  it("G/G/c reduces to M/M/1 exactly", () => {
    const w = ggcWait(80, 1, 0.01, 1, 1);
    // Wq = rho / (mu - lambda) = 0.8 / 20
    expect(w.mean).toBeCloseTo(0.04, 6);
  });
  it("gamma quantile of an exponential", () => {
    // exponential with mean 0.05: p99 = ln(100) * 0.05
    expect(gammaQuantileMoments(0.99, 0.05, 0.0025)).toBeCloseTo(Math.log(100) * 0.05, 3);
  });
  it("USL scales sub-linearly", () => {
    expect(usl(1, 0.05, 0.001)).toBeCloseTo(1);
    expect(usl(10, 0, 0)).toBeCloseTo(10);
    expect(usl(10, 0.05, 0.001)).toBeLessThan(10);
  });
  it("hot partition share grows with skew", () => {
    expect(hotPartitionShare(1_000_000, 0, 10)).toBeCloseTo(0.1, 3);
    expect(hotPartitionShare(1_000_000, 1.1, 10)).toBeGreaterThan(0.15);
  });
});

describe("fluid FIFO service", () => {
  it("passes traffic through when the server keeps up", () => {
    const f = new Fifo();
    f.push(makeCohort(0, 100, 100, 0, 10, 0, 10));
    const out: Array<{ a: number; s: number; n: number }> = [];
    serve(f, 1000, Infinity, 0, 10, 0, (c) => out.push({ a: c.a, s: c.s, n: c.n }));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ a: 0, s: 10, n: 100 });
  });
  it("drains a burst at the service rate", () => {
    const f = new Fifo();
    f.push(makeCohort(0, 100, 100, 0, 0, 0, 0));
    const out: Array<{ a: number; s: number; n: number }> = [];
    const r = serve(f, 10, Infinity, 0, 20, 0, (c) => out.push({ a: c.a, s: c.s, n: c.n }));
    expect(r.served).toBeCloseTo(100);
    expect(out[0].a).toBeCloseTo(0);
    expect(out[0].s).toBeCloseTo(10);
  });
  it("respects time and capacity limits, keeping the remainder", () => {
    const f = new Fifo();
    f.push(makeCohort(0, 100, 100, 0, 0, 0, 0));
    const r = serve(f, 10, 30, 0, 10, 0, () => {});
    expect(r.served).toBeCloseTo(30);
    expect(f.records).toBeCloseTo(70);
  });
  it("evicts by arrival time", () => {
    const f = new Fifo();
    f.push(makeCohort(0, 10, 10, 0, 10, 0, 10));
    f.push(makeCohort(0, 10, 10, 10, 10, 10, 20));
    const ev = f.evictArrivedBefore(15);
    expect(ev.records).toBeCloseTo(15);
    expect(f.records).toBeCloseTo(5);
  });
});

describe("statistics", () => {
  it("histogram quantiles are accurate to bucket resolution", () => {
    const h = new Histogram();
    for (let i = 1; i <= 1000; i++) h.add(i / 1000);
    expect(h.quantile(0.5)).toBeGreaterThan(0.46);
    expect(h.quantile(0.5)).toBeLessThan(0.54);
    expect(h.quantile(0.99)).toBeGreaterThan(0.93);
  });
  it("stat and wilson", () => {
    const s = stat([1, 2, 3, 4, 5]);
    expect(s.p50).toBe(3);
    expect(s.mean).toBe(3);
    const [lo, hi] = wilson(9, 10);
    expect(lo).toBeGreaterThan(0.5);
    expect(hi).toBeLessThanOrEqual(1);
  });
});
