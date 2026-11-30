/**
 * Shared hosting math: what each resident needs from its server, how CPU contention slows residents down, and
 * which flows leave a server as (billed) outbound traffic. Used by the analytic tier and the simulator so both
 * see the same server.
 */
import { backupRunBytes, hostSpec, num, str, type HostResources, type HostSpec } from "../catalog";
import { getHostLine } from "../catalog/hostplans";
import { SECONDS_PER_MONTH } from "../catalog/prices";
import type { ResolvedArchitecture, ResolvedComponent, ResolvedFlow } from "../spec/types";
import { parseSchedule } from "../spec/schedule";

export type ServerSpec = HostSpec & { monthly: number; line?: string; title: string };

/** Servers and who runs on them. */
export function residentsByHost(arch: ResolvedArchitecture): Map<string, ResolvedComponent[]> {
  const out = new Map<string, ResolvedComponent[]>();
  for (const c of arch.components) if (c.type.model.host) out.set(c.id, []);
  for (const c of arch.components) if (c.host && out.has(c.host)) out.get(c.host)!.push(c);
  return out;
}

export function serverSpec(c: ResolvedComponent): ServerSpec {
  return hostSpec(c.params, c.prices);
}

/** Resources a resident needs at 100% of its modelled capacity (profile estimate, overridden by hostCpu/hostMemory/hostDisk). */
export function residentResources(c: ResolvedComponent): HostResources {
  const base = c.profile?.resources(c.params) ?? { cpu: 0.5, memGb: 0.5, diskGb: 1 };
  const o = (k: string, v: number) => (num(c.params, k, 0) > 0 ? num(c.params, k, 0) : v);
  return { cpu: o("hostCpu", base.cpu), memGb: o("hostMemory", base.memGb), diskGb: o("hostDisk", base.diskGb), gpuGb: base.gpuGb };
}

/** Disk a resident fills at average load: retention windows of logs, fixed data of stores, and daily growth. */
export function residentDisk(c: ResolvedComponent, bytesIn: number): { usedGb: number; growthGbPerDay: number } {
  if (c.type.kind === "log") {
    const lm = c.type.model.log!;
    const retention = lm.retention(c.params);
    const repl = lm.replication(c.params);
    const initial = lm.initialBytes?.(c.params) ?? 0;
    if (Number.isFinite(retention) && retention < 10 * 365 * 86400) return { usedGb: (initial + bytesIn * repl * retention) / 1e9, growthGbPerDay: 0 };
    return { usedGb: initial / 1e9, growthGbPerDay: (bytesIn * repl * 86400) / 1e9 };
  }
  return { usedGb: residentResources(c).diskGb, growthGbPerDay: ((c.profile?.diskGrowth ?? 0) * bytesIn * 86400) / 1e9 };
}

/** Share of a resident's CPU used when idle (runtimes, GC, background merges). */
const IDLE_CPU = 0.05;
/** Passive tools (dashboards, VPN, CI server) burn this share of their CPU on average. */
const PASSIVE_CPU = 0.3;

/**
 * vCPU a resident burns at a given utilisation of its own capacity. Servers and logs scale with load; passive
 * pools use a constant share; batch jobs use their full CPU while running (`util` = 1) and nothing otherwise.
 */
export function cpuDemand(c: ResolvedComponent, res: HostResources, util: number): number {
  const k = c.type.kind;
  if (k === "pool" && !c.type.model.warehouse && !c.type.model.orchestrator) return res.cpu * PASSIVE_CPU;
  if (k === "batch") return res.cpu * Math.min(1, Math.max(0, util));
  const u = Math.min(1, Math.max(0, util));
  return res.cpu * (IDLE_CPU + (1 - IDLE_CPU) * u);
}

/** Memory a resident holds: heaps and caches grow under load up to its full footprint. */
export function memoryUse(c: ResolvedComponent, res: HostResources, util: number): number {
  if (c.type.kind === "batch") return util > 0 ? res.memGb : 0;
  return res.memGb * (0.75 + 0.25 * Math.min(1, Math.max(0, util)));
}

export interface Contention {
  host: string;
  /** vCPU available to residents (after OS reserve and shared-CPU discount). */
  available: number;
  demand: number;
  /** Capacity multiplier for every resident (1 = no contention). */
  factor: number;
}

export function availableCpu(s: HostSpec): number {
  return Math.max(0.1, s.vcpu * s.cpuShare - s.systemCpu);
}

export function availableMemory(s: HostSpec): number {
  return Math.max(0.1, s.memGb - s.systemMemGb);
}

/** CPU contention per server given each resident's utilisation. */
export function contention(arch: ResolvedArchitecture, utilOf: (c: ResolvedComponent) => number): Map<string, Contention> {
  const out = new Map<string, Contention>();
  for (const [hostId, residents] of residentsByHost(arch)) {
    const s = serverSpec(arch.byId.get(hostId)!);
    const available = availableCpu(s);
    let demand = 0;
    for (const r of residents) demand += cpuDemand(r, residentResources(r), utilOf(r));
    out.set(hostId, { host: hostId, available, demand, factor: demand > available ? available / demand : 1 });
  }
  return out;
}

export type FlowNetwork = "local" | "private" | "public" | "external";

/**
 * How a flow travels, seen from the sender's server: on the same server (local), over the provider's private
 * network (private, free), or over the internet (public, counts against the traffic quota). Flows whose sender
 * is not on a server are "external" (the cloud bills them, if at all).
 */
export function flowNetwork(arch: ResolvedArchitecture, f: ResolvedFlow): FlowNetwork {
  const from = arch.byId.get(f.from);
  const to = arch.byId.get(f.to);
  if (!from?.host) return "external";
  if (to?.host === from.host) return "local";
  if (to?.host) {
    const a = serverSpec(arch.byId.get(from.host)!);
    const b = serverSpec(arch.byId.get(to.host)!);
    const line = a.line ? getHostLine(a.line) : undefined;
    if (a.network === b.network && (line?.freePrivateTraffic ?? true)) return "private";
  }
  return "public";
}

/** Average seconds between runs of a cron-like schedule (daily when it cannot be parsed). */
export function schedulePeriod(c: ResolvedComponent): number {
  const s = str(c.params, "schedule", "");
  if (!s) return 86400;
  try {
    return Math.max(60, parseSchedule(s)?.every ?? 86400);
  } catch {
    return 86400;
  }
}

/** Backups leaving a server: bytes/s averaged over the month, attributed to the server holding the data. */
export function backupEgress(arch: ResolvedArchitecture): Array<{ backup: ResolvedComponent; from?: string; network: FlowNetwork; bytesPerSec: number; runBytes: number }> {
  const out: Array<{ backup: ResolvedComponent; from?: string; network: FlowNetwork; bytesPerSec: number; runBytes: number }> = [];
  for (const b of arch.components) {
    if (b.typeId !== "ops.backup") continue;
    const of = arch.byId.get(str(b.params, "of", ""));
    const dest = arch.byId.get(str(b.params, "destination", ""));
    const from = of?.type.model.host ? of.id : (of?.host ?? b.host);
    const runBytes = backupRunBytes(b.params) * num(b.params, "compression", 0.5);
    const bytesPerSec = runBytes / schedulePeriod(b);
    let network: FlowNetwork = "public";
    if (!from) network = "external";
    else {
      const destHost = dest?.type.model.host ? dest.id : dest?.host;
      if (destHost === from) network = "local";
      else if (destHost) {
        const a = serverSpec(arch.byId.get(from)!);
        const bb = serverSpec(arch.byId.get(destHost)!);
        if (a.network === bb.network) network = "private";
      }
    }
    out.push({ backup: b, from, network, bytesPerSec, runBytes });
  }
  return out;
}

/** USD per month for outbound traffic beyond the server's quota. */
export function overageMonthly(s: HostSpec, publicBytesPerMonth: number): number {
  if (!Number.isFinite(s.trafficBytes)) return 0;
  return Math.max(0, publicBytesPerMonth - s.trafficBytes) * s.overagePerByte;
}

export interface HostTraffic {
  /** Public outbound bytes/s (flows + responses + backups). */
  publicOut: number;
  /** Private-network outbound bytes/s. */
  privateOut: number;
  /** Inbound bytes/s from other servers or the internet. */
  inbound: number;
}

/**
 * Traffic per server from steady flow rates. `edgeBytes` gives bytes/s per flow id, `served` records/s served
 * per component (for response bytes).
 */
export function hostTraffic(arch: ResolvedArchitecture, edgeBytes: (flowId: string) => number, served: (id: string) => number): Map<string, HostTraffic> {
  const out = new Map<string, HostTraffic>();
  for (const id of residentsByHost(arch).keys()) out.set(id, { publicOut: 0, privateOut: 0, inbound: 0 });
  for (const f of arch.flows) {
    const bytes = edgeBytes(f.id);
    if (!(bytes > 0)) continue;
    const net = flowNetwork(arch, f);
    const from = arch.byId.get(f.from)!;
    const to = arch.byId.get(f.to);
    if (net === "public") out.get(from.host!)!.publicOut += bytes;
    else if (net === "private") out.get(from.host!)!.privateOut += bytes;
    if (to?.host && net !== "local") out.get(to.host)!.inbound += bytes;
  }
  for (const c of arch.components) {
    if (!c.host || !c.type.model.responseBytes) continue;
    out.get(c.host)!.publicOut += c.type.model.responseBytes(c.params, served(c.id));
  }
  for (const b of backupEgress(arch)) {
    if (!b.from) continue;
    const t = out.get(b.from);
    if (!t) continue;
    if (b.network === "public") t.publicOut += b.bytesPerSec;
    else if (b.network === "private") t.privateOut += b.bytesPerSec;
  }
  return out;
}

export const monthBytes = (bytesPerSec: number) => bytesPerSec * SECONDS_PER_MONTH;
