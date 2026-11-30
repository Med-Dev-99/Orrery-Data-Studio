/**
 * Hosting report: what runs where, whether it fits, what the servers really cost (plan, traffic overage, ops
 * labour), how fast disks fill, which data is protected by offsite backups (RPO/RTO), what is exposed to the
 * internet, and the cheapest plan that still fits each server.
 */
import { getHostLine, getHostPlan, HOST_PLANS, plansOfLine, num, str, type HostPlan, type HostSpec } from "../catalog";
import { SECONDS_PER_MONTH, HOURS_PER_MONTH } from "../catalog/prices";
import { analyze, type AnalyticResult } from "../analysis/analytic";
import type { ResolvedArchitecture, ResolvedComponent } from "../spec/types";
import {
  availableCpu,
  availableMemory,
  cpuDemand,
  hostTraffic,
  memoryUse,
  monthBytes,
  overageMonthly,
  residentDisk,
  residentResources,
  residentsByHost,
  schedulePeriod,
  serverSpec,
} from "./model";
import { backupRunBytes, backupStoredBytes } from "../catalog";

export interface ResidentReport {
  id: string;
  label: string;
  product: string;
  image?: string;
  cpu: number;
  memGb: number;
  diskGb: number;
  gpuGb: number;
  /** vCPU used at peak (analytic). */
  cpuAtPeak: number;
  ports: number[];
  public: boolean;
  stateful: boolean;
  opsHours: number;
  hostAgent: boolean;
}

export interface PlanSuggestion {
  plan: string;
  title: string;
  monthly: number;
  /** Positive: saving per month; negative: extra cost. */
  delta: number;
  reason: string;
}

export interface ServerReport {
  id: string;
  label: string;
  provider: string;
  plan: string;
  planTitle: string;
  line?: string;
  location: string;
  network: string;
  vcpu: number;
  dedicatedCpu: boolean;
  availableCpu: number;
  memGb: number;
  availableMemGb: number;
  diskGb: number;
  gpuGb: number;
  /** Included traffic in TB/month (Infinity = unmetered). */
  trafficTb: number;
  bandwidthGbps: number;
  residents: ResidentReport[];
  cpuReserved: number;
  /** vCPU wanted at peak. */
  cpuPeak: number;
  /** Capacity multiplier applied to residents at peak (1 = no contention). */
  cpuFactor: number;
  memReserved: number;
  memPeak: number;
  diskUsedGb: number;
  diskGrowthGbPerDay: number;
  daysToDiskFull?: number;
  publicOutTbMonth: number;
  privateOutTbMonth: number;
  /** Peak NIC utilisation (public + private + inbound at peak / bandwidth). */
  nicPeakUtil: number;
  serverMonthly: number;
  overageMonthly: number;
  labourHours: number;
  labourMonthly: number;
  totalMonthly: number;
  sla: number;
  suggestion?: PlanSuggestion;
  fits: boolean;
}

export interface BackupReport {
  id: string;
  label: string;
  method: string;
  destination: string;
  offsite: boolean;
  sameProvider: boolean;
  /** Worst-case data loss window in seconds. */
  rpo: number;
  /** Time to restore service from this backup, in seconds. */
  rto: number;
  runSeconds: number;
  storedGb: number;
  encrypted: boolean;
  tested: boolean;
}

export interface ProtectionReport {
  component: string;
  label: string;
  host?: string;
  dataGb: number;
  backups: BackupReport[];
  /** Best RPO/RTO across backups (Infinity when unprotected). */
  rpo: number;
  rto: number;
  offsite: boolean;
  needsBackup: boolean;
}

export interface ExposureReport {
  component: string;
  label: string;
  host: string;
  ports: number[];
  reason: string;
  datastore: boolean;
}

export interface HostingReport {
  servers: ServerReport[];
  /** Self-hostable components that are not placed on any server (priced as cloud instances). */
  unplaced: string[];
  protection: ProtectionReport[];
  exposure: ExposureReport[];
  /** Ops roles present in the design: role → component ids. */
  roles: Record<string, string[]>;
  /** Platforms (compose, PaaS, k3s) per server. */
  platforms: Record<string, string[]>;
  /** Series availability of the servers carrying data, as a fraction. */
  availability?: { value: number; downtimeMinutesPerMonth: number; servers: string[] };
  totals: {
    servers: number;
    vcpu: number;
    memGb: number;
    serversMonthly: number;
    overageMonthly: number;
    labourHours: number;
    labourRate: number;
    labourMonthly: number;
    /** Whole design, analytic monthly cost (includes labour when labourRate > 0). */
    designMonthly: number;
    /** Whole design without labour. */
    infraMonthly: number;
  };
}

const HEADROOM_CPU = 0.8;
const HEADROOM_MEM = 0.9;

function planFits(plan: HostPlan, s: HostSpec, need: { cpu: number; mem: number; disk: number; gpu: number; volumeGb: number }): boolean {
  const spec = { ...s, vcpu: plan.vcpu, cpuShare: plan.dedicated ? 1 : 0.85, memGb: plan.memGb };
  return availableCpu(spec) * HEADROOM_CPU >= need.cpu && availableMemory(spec) * HEADROOM_MEM >= need.mem && plan.diskGb + need.volumeGb >= need.disk && (plan.gpuGb ?? 0) >= need.gpu;
}

/** Cheapest plan of the same product line (then provider) that fits the server's peak needs with headroom. */
export function suggestPlan(c: ResolvedComponent, need: { cpu: number; mem: number; disk: number; gpu: number }): PlanSuggestion | undefined {
  const s = serverSpec(c);
  const current = getHostPlan(s.plan);
  if (!current) return undefined;
  const volumeGb = Math.max(0, num(c.params, "volumeGb", 0));
  // Where volumes can be attached, disk is solved with a volume, not a bigger plan.
  const line = getHostLine(current.line);
  const n = { ...need, disk: line && line.volumeGbMonth > 0 ? 0 : need.disk, volumeGb };
  const priceOfPlan = (p: HostPlan) => p.usdMonth + (s.monthly - (current.usdMonth ?? 0));
  const fitsNow = planFits(current, s, n);
  // Same product line first; when nothing in it fits, any plan of the same provider.
  let best = plansOfLine(current.line).find((p) => planFits(p, s, n));
  if (!best && !fitsNow) {
    best = HOST_PLANS.filter((p) => p.provider === current.provider && p.arch === current.arch && planFits(p, s, n)).sort((a, b) => a.usdMonth - b.usdMonth)[0];
  }
  if (!best) return undefined;
  if (best.id === current.id) return undefined;
  const delta = s.monthly - priceOfPlan(best);
  if (fitsNow && delta < 3) return undefined;
  return {
    plan: best.id,
    title: `${best.provider} ${best.title}`,
    monthly: priceOfPlan(best),
    delta,
    reason: fitsNow
      ? `peak needs ${need.cpu.toFixed(1)} vCPU / ${need.mem.toFixed(1)} GB / ${need.disk.toFixed(0)} GB disk; ${best.title} fits with headroom`
      : `needs ${need.cpu.toFixed(1)} vCPU / ${need.mem.toFixed(1)} GB / ${need.disk.toFixed(0)} GB disk with headroom; ${current.title} is too small`,
  };
}

function productOf(c: ResolvedComponent): string {
  return c.preset?.title ?? c.type.title;
}

/** Whether losing this component's disk loses data nobody can replay. */
function needsBackup(c: ResolvedComponent): boolean {
  if (c.profile?.backup === "none") return false;
  // In-memory stores are caches/sessions by default: losing them is an inconvenience, not data loss.
  if (c.typeId === "storage.redis") return false;
  const k = c.type.kind;
  if (k === "log") return c.typeId === "storage.s3" || c.typeId === "storage.iceberg";
  return !!c.type.stateful && (k === "server" || k === "sink" || k === "pool");
}

export function analyzeHosting(arch: ResolvedArchitecture, opts: { scenario?: string; peak?: AnalyticResult; avg?: AnalyticResult } = {}): HostingReport {
  const peak = opts.peak ?? analyze(arch, { scenario: opts.scenario, load: "peak" });
  const avg = opts.avg ?? analyze(arch, { scenario: opts.scenario, load: "avg" });
  const labourRate = arch.settings.labourRate;
  const byHost = residentsByHost(arch);
  const trafficAvg = hostTraffic(arch, (id) => avg.rates.edges.get(id)?.bytes ?? 0, (id) => avg.rates.served.get(id) ?? 0);
  const trafficPeak = hostTraffic(arch, (id) => peak.rates.edges.get(id)?.bytes ?? 0, (id) => peak.rates.served.get(id) ?? 0);
  const utilAtPeak = (c: ResolvedComponent) => {
    const n = peak.byId.get(c.id);
    if (!n) return 0;
    const f = n.cpuFactor ?? 1;
    const r = n.rho * f;
    return Number.isFinite(r) ? Math.min(1, r) : 1;
  };

  const servers: ServerReport[] = [];
  for (const [hostId, residents] of byHost) {
    const c = arch.byId.get(hostId)!;
    const s = serverSpec(c);
    const plan = getHostPlan(s.plan);
    const res = residents.map((r) => {
      const rr = residentResources(r);
      return {
        id: r.id,
        label: r.label,
        product: productOf(r),
        image: r.profile?.image,
        cpu: rr.cpu,
        memGb: rr.memGb,
        diskGb: rr.diskGb,
        gpuGb: rr.gpuGb ?? 0,
        cpuAtPeak: cpuDemand(r, rr, utilAtPeak(r)),
        ports: r.profile?.ports ?? [],
        public: !!r.profile?.public,
        stateful: !!r.type.stateful || r.type.kind === "log",
        opsHours: num(r.params, "opsHours", 0),
        hostAgent: !!r.profile?.hostAgent,
      } satisfies ResidentReport;
    });
    let diskUsed = 0;
    let growthPerDay = 0;
    for (const r of residents) {
      const d = residentDisk(r, avg.byId.get(r.id)?.bytesIn ?? 0);
      diskUsed += d.usedGb;
      growthPerDay += d.growthGbPerDay;
    }
    const cpuReserved = res.reduce((x, r) => x + r.cpu, 0);
    const cpuPeak = res.reduce((x, r) => x + r.cpuAtPeak, 0);
    // One-shot jobs (backups, batch) hold memory only while they run; the simulator checks the overlap.
    const memReserved = res.reduce((x, r, k) => x + (residents[k].type.kind === "batch" ? 0 : r.memGb), 0);
    const memPeak = residents.reduce((x, r) => x + memoryUse(r, residentResources(r), utilAtPeak(r)), 0);
    const gpuNeed = Math.max(0, ...res.map((r) => r.gpuGb));
    const availCpu = availableCpu(s);
    const tA = trafficAvg.get(hostId)!;
    const tP = trafficPeak.get(hostId)!;
    const overage = overageMonthly(s, monthBytes(tA.publicOut));
    const labourHours = num(c.params, "opsHours", 0) + res.reduce((x, r) => x + r.opsHours, 0);
    const free = s.diskGb - diskUsed;
    const fits = memReserved <= availableMemory(s) && diskUsed <= s.diskGb && cpuPeak <= availCpu && gpuNeed <= s.gpuGb;
    servers.push({
      id: hostId,
      label: c.label,
      provider: s.provider,
      plan: s.plan,
      planTitle: s.title,
      line: s.line,
      location: str(c.params, "location", "") || (s.line ? (getHostLine(s.line)?.locations[0] ?? "") : ""),
      network: s.network,
      vcpu: s.vcpu,
      dedicatedCpu: plan ? plan.dedicated : s.cpuShare >= 1,
      availableCpu: availCpu,
      memGb: s.memGb,
      availableMemGb: availableMemory(s),
      diskGb: s.diskGb,
      gpuGb: s.gpuGb,
      trafficTb: Number.isFinite(s.trafficBytes) ? s.trafficBytes / 1e12 : Infinity,
      bandwidthGbps: (s.bandwidth * 8) / 1e9,
      residents: res,
      cpuReserved,
      cpuPeak,
      cpuFactor: cpuPeak > availCpu ? availCpu / cpuPeak : 1,
      memReserved,
      memPeak,
      diskUsedGb: diskUsed,
      diskGrowthGbPerDay: growthPerDay,
      daysToDiskFull: growthPerDay > 0 ? Math.max(0, free) / growthPerDay : free < 0 ? 0 : undefined,
      publicOutTbMonth: monthBytes(tA.publicOut) / 1e12,
      privateOutTbMonth: monthBytes(tA.privateOut) / 1e12,
      nicPeakUtil: (tP.publicOut + tP.privateOut + tP.inbound) / Math.max(1, s.bandwidth),
      serverMonthly: s.monthly,
      overageMonthly: overage,
      labourHours,
      labourMonthly: labourHours * labourRate,
      totalMonthly: s.monthly + overage + labourHours * labourRate,
      sla: s.sla,
      suggestion: residents.length ? suggestPlan(c, { cpu: cpuPeak, mem: memReserved, disk: diskUsed + growthPerDay * 90, gpu: gpuNeed }) : undefined,
      fits,
    });
  }

  // Protection: every stateful resident with data nobody can replay needs an offsite backup.
  const backups = arch.components.filter((c) => c.typeId === "ops.backup");
  const protection: ProtectionReport[] = [];
  for (const c of arch.components) {
    if (!c.host && !c.type.model.host) continue;
    const isServer = !!c.type.model.host;
    if (isServer && !backups.some((b) => str(b.params, "of", "") === c.id) && !c.params.providerBackups) continue;
    if (!isServer && !needsBackup(c)) continue;
    const reps: BackupReport[] = [];
    for (const b of backups) {
      const of = str(b.params, "of", "");
      if (of !== c.id && !(of === c.host && !isServer)) continue;
      const dest = arch.byId.get(str(b.params, "destination", ""));
      const destHost = dest?.type.model.host ? dest.id : dest?.host;
      const myHost = isServer ? c.id : c.host;
      const sameServer = !!destHost && destHost === myHost;
      const sameProvider = !!destHost && !!myHost && serverSpec(arch.byId.get(destHost)!).provider === serverSpec(arch.byId.get(myHost)!).provider;
      const period = schedulePeriod(b);
      const runBytes = backupRunBytes(b.params);
      const runSeconds = runBytes / Math.max(1, num(b.params, "throughput", 60e6)) + 30;
      const rpo = b.params.walArchiving === true ? num(b.params, "archiveInterval", 60) : period + runSeconds;
      const size = num(b.params, "dataSize", 20e9);
      const rto = num(b.params, "provisionTime", 1800) + size / Math.max(1, num(b.params, "restoreThroughput", 120e6));
      reps.push({
        id: b.id,
        label: b.label,
        method: str(b.params, "method", "logical"),
        destination: dest ? dest.label : "offsite object storage",
        offsite: !sameServer,
        sameProvider,
        rpo,
        rto,
        runSeconds,
        storedGb: backupStoredBytes(b.params) / 1e9,
        encrypted: b.params.encrypted !== false,
        tested: b.params.restoreTested === true,
      });
    }
    if (isServer && c.params.providerBackups === true) {
      const s = serverSpec(c);
      reps.push({ id: `${c.id}:snapshots`, label: "Provider snapshot backups", method: "snapshot", destination: `${s.provider} backup space`, offsite: true, sameProvider: true, rpo: 86400, rto: 1800, runSeconds: 0, storedGb: s.diskGb * 0.5 * 7, encrypted: false, tested: false });
    }
    const dataGb = isServer ? serverSpec(c).diskGb * 0.5 : residentResources(c).diskGb;
    protection.push({
      component: c.id,
      label: c.label,
      host: c.host,
      dataGb,
      backups: reps,
      rpo: reps.length ? Math.min(...reps.map((r) => r.rpo)) : Infinity,
      rto: reps.length ? Math.min(...reps.map((r) => r.rto)) : Infinity,
      offsite: reps.some((r) => r.offsite && !r.sameProvider) || reps.some((r) => r.offsite && r.destination !== ""),
      needsBackup: !isServer,
    });
  }

  // Exposure: what the internet can reach directly.
  const exposure: ExposureReport[] = [];
  for (const c of arch.components) {
    if (!c.host) continue;
    const ins = arch.flows.filter((f) => f.to === c.id);
    const fromInternet = ins.filter((f) => {
      const src = arch.byId.get(f.from)!;
      // Connectors open the connection to databases, APIs and file drops: only inbound producers reach the server.
      if (src.type.kind === "source") return !!src.type.model.source!.inbound;
      return !src.host && src.type.family === "network";
    });
    const isPublic = !!c.profile?.public;
    if (!isPublic && !fromInternet.length) continue;
    const datastore = !!c.type.stateful && c.type.family !== "network";
    exposure.push({
      component: c.id,
      label: c.label,
      host: arch.byId.get(c.host)?.label ?? c.host,
      ports: c.profile?.ports ?? [],
      reason: isPublic ? "internet-facing by design" : `receives traffic directly from ${fromInternet.map((f) => f.from).join(", ")}`,
      datastore,
    });
  }

  const roles: Record<string, string[]> = {};
  const addRole = (r: string, id: string) => (roles[r] ??= []).push(id);
  for (const c of arch.components) {
    if (c.typeId === "ops.service" || c.typeId === "governance.catalog") addRole(str(c.params, "role", "other"), c.id);
    if (c.typeId === "ops.backup") addRole("backup", c.id);
    if (c.typeId === "network.proxy") addRole("proxy", c.id);
    if (c.typeId === "network.cdn") addRole("cdn", c.id);
  }
  const platforms: Record<string, string[]> = {};
  for (const c of arch.components) if (c.typeId === "hosting.platform" && c.host) (platforms[c.host] ??= []).push(c.id);

  const unplaced = byHost.size
    ? arch.components.filter((c) => !c.host && !c.type.model.host && c.profile && c.preset?.cloud === "self" && c.type.kind !== "source").map((c) => c.id)
    : [];

  // Servers in the data path, in series: any one down stops the flow.
  const pathServers = [...byHost.entries()].filter(([, rs]) => rs.some((r) => r.type.kind !== "pool" && r.type.kind !== "batch")).map(([id]) => id);
  const availability = pathServers.length
    ? (() => {
        const v = pathServers.reduce((a, id) => a * serverSpec(arch.byId.get(id)!).sla, 1);
        return { value: v, downtimeMinutesPerMonth: (1 - v) * HOURS_PER_MONTH * 60, servers: pathServers };
      })()
    : undefined;

  const labourHours = arch.components.reduce((x, c) => x + num(c.params, "opsHours", 0), 0);
  const designMonthly = avg.monthlyCost;
  const labourMonthly = labourHours * labourRate * arch.settings.fx;
  return {
    servers,
    unplaced,
    protection,
    exposure,
    roles,
    platforms,
    availability,
    totals: {
      servers: servers.length,
      vcpu: servers.reduce((x, s) => x + s.vcpu, 0),
      memGb: servers.reduce((x, s) => x + s.memGb, 0),
      serversMonthly: servers.reduce((x, s) => x + s.serverMonthly, 0),
      overageMonthly: servers.reduce((x, s) => x + s.overageMonthly, 0),
      labourHours,
      labourRate,
      labourMonthly,
      designMonthly,
      infraMonthly: designMonthly - labourMonthly,
    },
  };
}

export const SECONDS_IN_MONTH = SECONDS_PER_MONTH;
