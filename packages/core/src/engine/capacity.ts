import type { CapacityEnv, CapacityInfo, LatencyInfo } from "../catalog";
import type { ResolvedComponent } from "../spec/types";
import { ggcWait, uniformMoments, type WaitDistribution } from "./queueing";

export interface NodeCapacity extends CapacityInfo {
  jobSize: number;
  cs2: number;
  latency: LatencyInfo;
}

const UNLIMITED: CapacityInfo = { recordsPerSec: 1e12, servers: 1, serviceTime: 0, limitedBy: "not limiting" };

/** Capacity and processing latency of a server/sink component under a given environment. */
export function nodeCapacity(c: ResolvedComponent, env: CapacityEnv): NodeCapacity {
  const m = c.type.model;
  const cap = m.capacity ? m.capacity(c.params, env) : UNLIMITED;
  const lat = m.latency ? m.latency(c.params, env) : { mean: 0, cv: 0 };
  return {
    ...cap,
    recordsPerSec: Math.max(0, cap.recordsPerSec),
    jobSize: Math.max(1, cap.jobSize ?? 1),
    cs2: cap.cs2 ?? 1,
    latency: lat,
  };
}

export interface MicroLatency {
  mean: number;
  variance: number;
  wait: WaitDistribution;
}

/**
 * Sub-tick latency added by a component: stochastic queueing (G/G/c), processing time and batching window.
 * `arrivalRate` is in records/s; queueing is computed on jobs (records / jobSize).
 */
export function microLatency(cap: NodeCapacity, arrivalRate: number, ca2 = 1, latencyScale = 1): MicroLatency {
  const jobs = arrivalRate / cap.jobSize;
  const wait =
    cap.serviceTime > 0 && cap.recordsPerSec < 1e11
      ? ggcWait(jobs, cap.servers, cap.serviceTime * latencyScale, ca2, cap.cs2)
      : { pWait: 0, rate: Infinity, mean: 0, variance: 0, rho: 0 };
  const svcMean = cap.latency.mean * latencyScale;
  const svcVar = (cap.latency.cv * svcMean) ** 2;
  const bw = uniformMoments(cap.latency.batchWindow ?? 0);
  return { mean: wait.mean + svcMean + bw.mean, variance: wait.variance + svcVar + bw.variance, wait };
}
