/**
 * Self-hosting review rules: servers that do not fit their residents, disks that fill, traffic overage, data
 * without offsite backups, databases reachable from the internet, missing monitoring/VPN, and plans that are
 * bigger than needed. Every finding carries evidence and, where it can, a patch.
 */
import { bool, getHostPlan, num, str } from "../catalog";
import type { Finding } from "../analysis/review";
import type { AnalyticResult } from "../analysis/analytic";
import type { ResolvedArchitecture } from "../spec/types";
import { formatDuration, formatMoney, formatNumber, formatPct } from "../units";
import type { HostingReport } from "./analysis";

type Add = (f: Omit<Finding, "id">) => void;

const DATASTORE_FAMILIES = new Set(["storage"]);

export function hostingFindings(arch: ResolvedArchitecture, report: HostingReport, peak: AnalyticResult, add: Add): void {
  const cur = arch.settings.currency;
  const money = (usd: number) => formatMoney(usd * arch.settings.fx, cur);
  const servers = report.servers;
  if (!servers.length) return;

  for (const s of servers) {
    const planFix = s.suggestion && s.suggestion.delta < 0 ? { description: `set ${s.id}.plan = ${s.suggestion.plan} (${s.suggestion.title}, +${money(-s.suggestion.delta)}/month)`, patches: [{ op: "setParam" as const, component: s.id, param: "plan", value: s.suggestion.plan }] } : undefined;
    // ---- CPU
    if (s.cpuFactor < 1) {
      add({
        rule: "host-cpu-contention",
        severity: s.cpuFactor < 0.7 ? "critical" : "high",
        category: "performance",
        component: s.id,
        title: `${s.label} runs out of CPU at peak`,
        detail: `Residents want ${formatNumber(s.cpuPeak)} vCPU at peak but ${formatNumber(s.availableCpu)} are available (${s.vcpu} ${s.dedicatedCpu ? "dedicated" : "shared"} vCPU minus the OS reserve). Everything on the server slows to ${formatPct(s.cpuFactor)} of its speed.`,
        recommendation: s.suggestion ? `Move to ${s.suggestion.title}, or move the busiest resident (${busiest(s)}) to another server.` : `Move the busiest resident (${busiest(s)}) to another server, or use a bigger plan.`,
        evidence: { cpuWanted: Number(s.cpuPeak.toFixed(2)), cpuAvailable: Number(s.availableCpu.toFixed(2)), slowdown: Number(s.cpuFactor.toFixed(2)) },
        fix: planFix,
      });
    } else if (s.cpuPeak > s.availableCpu * 0.8) {
      add({
        rule: "host-cpu-headroom",
        severity: "medium",
        category: "performance",
        component: s.id,
        title: `${s.label} has little CPU headroom`,
        detail: `Peak demand ${formatNumber(s.cpuPeak)} of ${formatNumber(s.availableCpu)} vCPU (${formatPct(s.cpuPeak / s.availableCpu)}): a traffic spike or a backup run will slow every resident.`,
        recommendation: "Keep shared servers below ~70% CPU at peak; schedule backups and batch jobs off-peak.",
        evidence: { cpuWanted: Number(s.cpuPeak.toFixed(2)), cpuAvailable: Number(s.availableCpu.toFixed(2)) },
      });
    }
    // ---- memory
    if (s.memReserved > s.availableMemGb) {
      add({
        rule: "host-memory-overcommit",
        severity: "critical",
        category: "reliability",
        component: s.id,
        title: `${s.label} does not have enough memory`,
        detail: `Residents need ${formatNumber(s.memReserved)} GB but ${formatNumber(s.availableMemGb)} GB are available after the OS. Under load the kernel OOM killer will terminate the largest container (${largestMem(s)}) and it will restart in a loop.`,
        recommendation: s.suggestion ? `Move to ${s.suggestion.title} or set container memory limits and move a resident.` : "Set container memory limits and move a resident to another server.",
        evidence: { memoryNeeded: Number(s.memReserved.toFixed(1)), memoryAvailable: Number(s.availableMemGb.toFixed(1)) },
        fix: planFix,
      });
    }
    // ---- GPU
    const gpu = Math.max(0, ...s.residents.map((r) => r.gpuGb));
    if (gpu > s.gpuGb) {
      add({
        rule: "host-gpu-missing",
        severity: "critical",
        category: "performance",
        component: s.id,
        title: `${s.label} has no GPU for ${s.residents.find((r) => r.gpuGb > s.gpuGb)?.label}`,
        detail: `A resident needs ${gpu} GB of GPU memory; ${s.planTitle} has ${s.gpuGb ? `${s.gpuGb} GB` : "none"}. On CPU, inference is 10-100× slower.`,
        recommendation: "Use a GPU server (Hetzner GEX44 or similar) for model serving, or a hosted API.",
        evidence: { gpuNeeded: gpu, gpuAvailable: s.gpuGb },
      });
    }
    // ---- disk
    const volumeFix = (needGb: number) => {
      const c = arch.byId.get(s.id)!;
      const current = num(c.params, "volumeGb", 0);
      const extra = Math.ceil(Math.max(10, needGb) / 10) * 10;
      return { description: `set ${s.id}.volumeGb = ${current + extra}`, patches: [{ op: "setParam" as const, component: s.id, param: "volumeGb", value: current + extra }] };
    };
    if (s.diskUsedGb > s.diskGb) {
      add({
        rule: "host-disk-full",
        severity: "critical",
        category: "reliability",
        component: s.id,
        title: `${s.label} disk is too small`,
        detail: `Residents need ${formatNumber(s.diskUsedGb)} GB (data, retention windows, images) on a ${s.diskGb} GB disk. Databases stop accepting writes and logs stop when it is full.`,
        recommendation: "Attach a volume, shorten retention, or move a data-heavy resident.",
        evidence: { diskNeeded: Math.round(s.diskUsedGb), disk: s.diskGb },
        fix: volumeFix(s.diskUsedGb - s.diskGb + s.diskGrowthGbPerDay * 90),
      });
    } else if (s.daysToDiskFull !== undefined && s.daysToDiskFull < 90) {
      add({
        rule: "host-disk-runway",
        severity: s.daysToDiskFull < 30 ? "high" : "medium",
        category: "reliability",
        component: s.id,
        title: `${s.label} disk fills in ${Math.round(s.daysToDiskFull)} days`,
        detail: `Data grows by ${formatNumber(s.diskGrowthGbPerDay)} GB/day without a retention limit; ${formatNumber(s.diskGb - s.diskUsedGb)} GB are free.`,
        recommendation: "Add a retention/TTL policy, move cold data to object storage, or attach a volume; alert at 80% disk.",
        evidence: { growthGbPerDay: Number(s.diskGrowthGbPerDay.toFixed(2)), freeGb: Math.round(s.diskGb - s.diskUsedGb), days: Math.round(s.daysToDiskFull) },
        fix: volumeFix(s.diskGrowthGbPerDay * 180 - (s.diskGb - s.diskUsedGb)),
      });
    }
    // ---- traffic
    if (s.overageMonthly > 1) {
      add({
        rule: "host-traffic-overage",
        severity: s.overageMonthly > s.serverMonthly ? "high" : "medium",
        category: "cost",
        component: s.id,
        title: `${s.label} exceeds its traffic allowance`,
        detail: `${formatNumber(s.publicOutTbMonth)} TB/month outbound vs ${s.trafficTb} TB included: ${money(s.overageMonthly)}/month overage on a ${money(s.serverMonthly)} server.`,
        recommendation: "Put a CDN in front of static and cacheable responses, compress responses, or use a plan/provider with unmetered traffic (dedicated servers, OVHcloud).",
        evidence: { outboundTb: Number(s.publicOutTbMonth.toFixed(2)), includedTb: s.trafficTb, overage: Math.round(s.overageMonthly) },
      });
    }
    if (s.nicPeakUtil > 0.7) {
      add({
        rule: "host-network-saturation",
        severity: s.nicPeakUtil >= 1 ? "critical" : "high",
        category: "performance",
        component: s.id,
        title: `${s.label} network link is ${s.nicPeakUtil >= 1 ? "saturated" : "nearly saturated"} at peak`,
        detail: `Peak traffic uses ${formatPct(s.nicPeakUtil)} of its ${formatNumber(s.bandwidthGbps)} Gbit/s link (inbound + outbound + private).`,
        recommendation: "Spread residents across servers, offload downloads to a CDN or object storage, or pick a plan with a faster uplink.",
        evidence: { linkUtilisation: Number(s.nicPeakUtil.toFixed(2)), gbps: s.bandwidthGbps },
      });
    }
    // ---- right-sizing
    if (s.fits && s.suggestion && s.suggestion.delta >= 3 && s.suggestion.delta / Math.max(1, s.serverMonthly) >= 0.25) {
      add({
        rule: "host-oversized",
        severity: "low",
        category: "cost",
        component: s.id,
        title: `${s.label} is larger than it needs to be`,
        detail: `${s.suggestion.reason}. Saves ${money(s.suggestion.delta)}/month.`,
        recommendation: `Resize to ${s.suggestion.title} (keep ~30% headroom for spikes; resize again before growth).`,
        evidence: { saving: Math.round(s.suggestion.delta), suggested: s.suggestion.plan },
        fix: { description: `set ${s.id}.plan = ${s.suggestion.plan}`, patches: [{ op: "setParam", component: s.id, param: "plan", value: s.suggestion.plan }] },
      });
    }
    // ---- shared vCPU for databases
    const db = s.residents.find((r) => r.stateful && DATASTORE_FAMILIES.has(arch.byId.get(r.id)!.type.family) && r.cpuAtPeak > 1);
    if (db && !s.dedicatedCpu) {
      add({
        rule: "host-shared-cpu-database",
        severity: "low",
        category: "performance",
        component: s.id,
        title: `${db.label} runs on shared vCPUs`,
        detail: `${s.planTitle} shares physical cores with other tenants: steal time makes query and commit latency unpredictable.`,
        recommendation: "Use a dedicated-vCPU plan (Hetzner CCX, DigitalOcean General Purpose) for databases with steady load.",
        evidence: { plan: s.plan },
      });
    }
    // ---- ARM images
    const plan = getHostPlan(s.plan);
    if (plan?.arch === "arm") {
      const custom = s.residents.filter((r) => r.image?.includes("OWNER"));
      if (custom.length) {
        add({
          rule: "host-arm-images",
          severity: "info",
          category: "operability",
          component: s.id,
          title: `${s.label} is an Arm64 server`,
          detail: `Your own images (${custom.map((r) => r.label).join(", ")}) must be built for linux/arm64.`,
          recommendation: "Build multi-arch images (docker buildx --platform linux/amd64,linux/arm64).",
          evidence: { arch: "arm64" },
        });
      }
    }
    // ---- autoscaling on compose
    const platforms = (report.platforms[s.id] ?? []).map((id) => arch.byId.get(id)!);
    const canScale = platforms.some((p) => bool(p.params, "autoscaling", false));
    for (const r of s.residents) {
      const c = arch.byId.get(r.id)!;
      if (canScale || !c.type.model.autoscale?.(c.params) || c.typeId === "compute.lambda") continue;
      add({
        rule: "host-no-autoscaling",
        severity: "medium",
        category: "reliability",
        component: c.id,
        title: `${c.label} assumes autoscaling that ${s.label} does not have`,
        detail: "Docker Compose and single-server PaaS run a fixed number of replicas: the simulation's autoscaling will not happen in production.",
        recommendation: "Set a fixed replica count sized for peak, or run k3s/Nomad with an autoscaler.",
        evidence: { server: s.id },
        fix: { description: `set ${c.id}.autoscale = false`, patches: [{ op: "setParam", component: c.id, param: "autoscale", value: false }] },
      });
    }
    // ---- replicas on one server
    for (const r of s.residents) {
      const c = arch.byId.get(r.id)!;
      const p = c.params;
      const replicated = (c.typeId === "stream.kafka" && num(p, "replication", 1) > 1 && num(p, "brokers", 1) > 1) || (c.typeId === "storage.redis" && num(p, "replicasPerShard", 0) > 0) || (c.typeId === "storage.postgres" && (bool(p, "multiAz") || num(p, "readReplicas", 0) > 0));
      if (!replicated) continue;
      add({
        rule: "host-replicas-colocated",
        severity: "medium",
        category: "reliability",
        component: c.id,
        title: `${c.label}'s replicas share one server`,
        detail: `Replicas (brokers, standbys, read replicas) all run on ${s.label}: they cost CPU and memory but do not survive the server failing.`,
        recommendation: "Run the replica on a second server (another location if possible), or drop it and rely on offsite backups.",
        evidence: { server: s.id },
      });
    }
  }

  // ---- data protection
  for (const p of report.protection) {
    if (!p.needsBackup) continue;
    const c = arch.byId.get(p.component)!;
    if (!p.backups.length) {
      add({
        rule: "no-backup",
        severity: "critical",
        category: "reliability",
        component: c.id,
        title: `${c.label} has no backup`,
        detail: `${formatNumber(p.dataGb)} GB of data lives only on ${arch.byId.get(c.host!)?.label ?? "one server"}. A disk failure, a bad migration or ransomware loses it for good.`,
        recommendation: "Back it up daily to offsite object storage (restic/pgBackRest to B2, R2 or a Storage Box) and test a restore.",
        evidence: { dataGb: Math.round(p.dataGb) },
        fix: {
          description: `add a nightly restic backup of ${c.id} to offsite object storage`,
          patches: [{ op: "addComponent", id: uniqueId(arch, `${c.id}_backup`), component: { type: c.profile?.backup === "pg_dump" ? "pgbackrest" : "restic", label: `${c.label} backup`, host: c.host, params: { of: c.id, schedule: "0 3 * * *" } } }],
        },
      });
      continue;
    }
    if (!p.backups.some((b) => b.offsite)) {
      add({
        rule: "backup-not-offsite",
        severity: "high",
        category: "reliability",
        component: c.id,
        title: `${c.label} is backed up to the same server`,
        detail: "The backup shares the blast radius of the data: losing the server loses both.",
        recommendation: "Send backups to another provider (B2, R2, Wasabi) or at least another server; keep the repository append-only.",
        evidence: { destinations: p.backups.map((b) => b.destination).join(", ") },
      });
    } else if (p.backups.every((b) => b.sameProvider)) {
      add({
        rule: "backup-same-provider",
        severity: "low",
        category: "reliability",
        component: c.id,
        title: `${c.label}'s backups stay with the same provider`,
        detail: "An account suspension, billing problem or provider-wide incident would take the data and its backups together.",
        recommendation: "Keep one copy at another provider (3-2-1 rule).",
        evidence: { destinations: p.backups.map((b) => b.destination).join(", ") },
      });
    }
    if (p.rpo > 86400 * 1.5) {
      add({
        rule: "backup-rpo",
        severity: "medium",
        category: "reliability",
        component: c.id,
        title: `${c.label} can lose up to ${formatDuration(p.rpo)} of data`,
        detail: `The most frequent backup runs every ${formatDuration(p.rpo)} (worst-case data loss).`,
        recommendation: "Back up at least daily; add continuous WAL/binlog archiving (pgBackRest, WAL-G) for minutes of RPO.",
        evidence: { rpoSeconds: Math.round(p.rpo) },
      });
    }
    if (p.rto > 4 * 3600) {
      add({
        rule: "backup-rto",
        severity: "medium",
        category: "reliability",
        component: c.id,
        title: `Restoring ${c.label} takes ${formatDuration(p.rto)}`,
        detail: `Rebuild plus restore at the configured restore throughput: the service is down for that long after losing its server.`,
        recommendation: "Keep a warm standby on a second server, restore from a closer destination, or use physical backups (faster than logical dumps).",
        evidence: { rtoSeconds: Math.round(p.rto) },
      });
    }
    if (p.backups.every((b) => !b.tested)) {
      add({
        rule: "backup-untested",
        severity: "low",
        category: "operability",
        component: c.id,
        title: `${c.label}'s restore has never been tested`,
        detail: "Backups that were never restored fail when they are needed (missing roles, wrong paths, expired keys).",
        recommendation: "Schedule a monthly restore drill to a scratch server and mark restoreTested: true.",
        evidence: { backups: p.backups.length },
      });
    }
    if (p.backups.some((b) => !b.encrypted) && c.data.classification !== "public") {
      add({
        rule: "backup-unencrypted",
        severity: c.data.classification === "pii" || c.data.classification === "sensitive" ? "high" : "low",
        category: "governance",
        component: c.id,
        title: `${c.label}'s backups are not encrypted`,
        detail: "Anyone with access to the backup storage can read the data.",
        recommendation: "Use client-side encryption (restic, borg and kopia encrypt by default).",
        evidence: { classification: c.data.classification },
      });
    }
  }

  // ---- exposure
  const proxies = arch.components.filter((c) => c.typeId === "network.proxy" || c.typeId === "network.cdn" || c.typeId === "ingest.gateway");
  for (const e of report.exposure) {
    const c = arch.byId.get(e.component)!;
    if (e.datastore) {
      add({
        rule: "public-datastore",
        severity: "critical",
        category: "governance",
        component: c.id,
        title: `${c.label} is reachable from the internet`,
        detail: `${e.reason}. Databases exposed to the internet are scanned within minutes; default credentials and unpatched versions get exploited.`,
        recommendation: "Keep datastores on the private network; put an API in front and expose only the reverse proxy (80/443).",
        evidence: { ports: e.ports.join(",") || "-" },
      });
    } else if (!c.profile?.public && c.type.family !== "network" && !proxies.length) {
      add({
        rule: "no-reverse-proxy",
        severity: "medium",
        category: "operability",
        component: c.id,
        title: `${c.label} is exposed without a reverse proxy`,
        detail: `${e.reason}: no TLS termination, rate limiting or zero-downtime switch-over in front of it.`,
        recommendation: "Put Caddy (automatic HTTPS) or Traefik in front and publish only ports 80/443.",
        evidence: { server: e.host },
      });
    }
  }

  // ---- ops essentials
  const has = (...roles: string[]) => roles.some((r) => (report.roles[r] ?? []).length > 0);
  if (!has("monitoring", "metrics", "observability")) {
    add({
      rule: "no-monitoring",
      severity: "medium",
      category: "operability",
      title: "Servers without monitoring",
      detail: `${servers.length} server(s) but no metrics/monitoring tool: CPU steal, full disks and OOM kills will be discovered by users.`,
      recommendation: "Add Prometheus + Grafana (or Netdata/Beszel) with node-exporter and cAdvisor; the selfhost generator wires the scrape targets.",
      evidence: { servers: servers.length },
    });
  }
  const uptime = report.roles["uptime"] ?? [];
  if (!uptime.length) {
    add({
      rule: "no-uptime-check",
      severity: "medium",
      category: "operability",
      title: "No external uptime check",
      detail: "Nothing checks the public endpoints from outside: an outage is noticed when customers complain.",
      recommendation: "Add an uptime check from another provider (UptimeRobot, Better Stack, or Uptime Kuma on a separate server).",
      evidence: { servers: servers.length },
    });
  } else {
    const hostsOfUptime = new Set(uptime.map((id) => arch.byId.get(id)!.host).filter(Boolean));
    const dataHosts = new Set(report.availability?.servers ?? []);
    if (uptime.every((id) => arch.byId.get(id)!.host) && [...hostsOfUptime].every((h) => dataHosts.has(h!))) {
      add({
        rule: "uptime-on-same-server",
        severity: "medium",
        category: "operability",
        title: "Uptime checks run on the servers they watch",
        detail: "When that server goes down, the check that should alert you goes down with it.",
        recommendation: "Run the uptime check on a separate server or use a SaaS checker.",
        evidence: { checks: uptime.join(",") },
      });
    }
  }
  if (!has("vpn", "access")) {
    add({
      rule: "no-private-admin",
      severity: "low",
      category: "governance",
      title: "SSH and admin UIs are on the public internet",
      detail: "Without a VPN or access proxy, SSH and dashboards (Grafana, database consoles) are reachable by anyone who finds the IP.",
      recommendation: "Use Tailscale/WireGuard (or Cloudflare Access) and allow SSH only from the VPN; the generated firewall does this when a VPN is present.",
      evidence: { servers: servers.length },
    });
  }
  if (report.totals.labourHours > 2 && report.totals.labourRate === 0) {
    add({
      rule: "labour-not-priced",
      severity: "info",
      category: "cost",
      title: `${formatNumber(report.totals.labourHours)} h/month of ops work are not in the cost`,
      detail: "Self-hosting trades cloud fees for hands-on time (patching, upgrades, restores, incidents). The monthly cost only counts servers and services.",
      recommendation: "Set settings.labourRate (USD/hour) to compare total cost of ownership with managed services.",
      evidence: { hours: Number(report.totals.labourHours.toFixed(1)) },
    });
  }
  if (report.availability && report.availability.servers.length === 1 && servers.length >= 1) {
    add({
      rule: "single-server",
      severity: "info",
      category: "reliability",
      title: "One server carries the whole data path",
      detail: `Expected downtime ≈ ${formatNumber(report.availability.downtimeMinutesPerMonth)} min/month (${formatPct(report.availability.value, 2)} availability) plus restore time after a loss.`,
      recommendation: "Fine for early products; add a second server for the database standby once downtime costs more than a server.",
      evidence: { availability: Number(report.availability.value.toFixed(4)) },
    });
  }
  for (const id of report.unplaced) {
    const c = arch.byId.get(id)!;
    add({
      rule: "host-unplaced",
      severity: "info",
      category: "cost",
      component: id,
      title: `${c.label} is self-managed but not placed on a server`,
      detail: "It is priced as cloud instances. Place it on one of your servers (host:) to price and size it with them.",
      recommendation: `Set host: ${report.servers[0].id} (or another server).`,
      evidence: { servers: report.servers.length },
      fix: { description: `set ${id}.host = ${report.servers[0].id}`, patches: [{ op: "setParam", component: id, param: "host", value: report.servers[0].id }] },
    });
  }
  void peak;
  void str;
}

function busiest(s: HostingReport["servers"][number]): string {
  return [...s.residents].sort((a, b) => b.cpuAtPeak - a.cpuAtPeak)[0]?.label ?? "-";
}

function largestMem(s: HostingReport["servers"][number]): string {
  return [...s.residents].sort((a, b) => b.memGb - a.memGb)[0]?.label ?? "-";
}

function uniqueId(arch: ResolvedArchitecture, base: string): string {
  if (!arch.byId.has(base)) return base;
  for (let i = 2; ; i++) if (!arch.byId.has(`${base}${i}`)) return `${base}${i}`;
}
