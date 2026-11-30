import { priceOf, HOURS_PER_MONTH } from "../prices";
import { batchParams, bool, containerHourly, costFactorParam, defineType, fm, num, str } from "../common";
import { getHostLine, getHostPlan, HOST_PLANS } from "../hostplans";
import type { ComponentType, HostSpec, ParamDef, Params } from "../types";
import type { PriceOverrides } from "../prices";

const PLAN_IDS = [...HOST_PLANS.map((p) => p.id), "custom"];

/** Hardware and terms of a server: plan table values, overridden by explicit params. */
export function hostSpec(p: Params, prices?: PriceOverrides): HostSpec & { monthly: number; line?: string; title: string } {
  const planId = str(p, "plan", "hetzner.cx33");
  const plan = getHostPlan(planId);
  const line = plan ? getHostLine(plan.line) : undefined;
  const has = (k: string) => typeof p[k] === "number" && Number.isFinite(p[k] as number) && (p[k] as number) >= 0;
  const vcpu = has("vcpu") ? num(p, "vcpu") : (plan?.vcpu ?? 2);
  const memGb = has("memoryGb") ? num(p, "memoryGb") : (plan?.memGb ?? 4);
  const baseDisk = has("diskGb") ? num(p, "diskGb") : (plan?.diskGb ?? 40);
  const volumeGb = Math.max(0, num(p, "volumeGb", 0));
  const trafficTb = has("trafficTb") ? num(p, "trafficTb") : (plan?.trafficTb ?? 20);
  const bandwidthGbps = has("bandwidthGbps") ? num(p, "bandwidthGbps") : (plan?.bandwidthGbps ?? 1);
  const shared = plan ? !plan.dedicated : !bool(p, "dedicatedCpu", false);
  const serverMonth = has("monthlyPrice") ? num(p, "monthlyPrice") : plan ? priceOf(`${plan.id}.month`, prices) : 0;
  const overagePerTb = has("overagePerTb") ? num(p, "overagePerTb") : line ? priceOf(`${line.id}.overage.tb`, prices) : 0;
  const volumeMonth = line ? volumeGb * priceOf(`${line.id}.volume.gb_month`, prices) : 0;
  const backups = bool(p, "providerBackups", false) ? serverMonth * (line?.backupShare ?? 0.2) : 0;
  return {
    plan: planId,
    provider: plan?.provider ?? str(p, "provider", "custom"),
    title: plan ? `${plan.provider} ${plan.title}` : "Custom server",
    line: plan?.line,
    vcpu,
    cpuShare: (shared ? 0.85 : 1) * num(p, "cpuEfficiency", 1),
    memGb,
    diskGb: baseDisk + volumeGb,
    gpuGb: plan?.gpuGb ?? Math.max(0, num(p, "gpuGb", 0)),
    trafficBytes: trafficTb === Infinity || trafficTb >= 1e6 ? Infinity : trafficTb * 1e12,
    bandwidth: (bandwidthGbps * 1e9) / 8,
    overagePerByte: overagePerTb / 1e12,
    systemCpu: num(p, "systemCpu", 0.25),
    systemMemGb: num(p, "systemMemoryGb", 0.75),
    network: `${plan?.provider ?? "custom"}:${str(p, "privateNetwork", "default")}`,
    sla: num(p, "sla", 0.999),
    monthly: serverMonth + volumeMonth + backups,
  };
}

const opsHours = (d: number): ParamDef => ({
  key: "opsHours",
  label: "Ops work (hours/month)",
  kind: "number",
  default: d,
  min: 0,
  description: "Hands-on maintenance per month (patching, upgrades, incidents). Priced at settings.labourRate in the TCO.",
});

const ROLES = ["monitoring", "metrics", "logs", "tracing", "uptime", "alerting", "errors", "vpn", "access", "firewall", "waf", "secrets", "identity", "git", "ci", "registry", "dns", "mail", "analytics", "automation", "status_page", "other"] as const;
export type OpsRole = (typeof ROLES)[number];

export const hostingTypes: ComponentType[] = [
  defineType({
    type: "hosting.server",
    family: "hosting",
    kind: "pool",
    title: "Server (VPS / dedicated)",
    description:
      "A machine you rent or own. Components placed on it share its vCPUs, memory, disk and network: a busy neighbour slows everyone, memory overcommit gets containers OOM-killed, a full disk stops writes, and a server outage takes every resident down. Billed per month with an included traffic quota.",
    examples: ["Hetzner Cloud", "Hetzner AX", "DigitalOcean Droplet", "Vultr", "Linode", "OVHcloud VPS", "Lightsail", "EC2", "home lab"],
    icon: "server",
    stateful: true,
    params: [
      { key: "plan", label: "Plan", kind: "enum", default: "hetzner.cx33", options: PLAN_IDS, description: "Provider plan (vCPU, RAM, disk, traffic, price). 'custom' uses the values below.", tunable: { min: 0, max: PLAN_IDS.length - 1, options: PLAN_IDS } },
      { key: "vcpu", label: "vCPU", kind: "number", description: "Override the plan's vCPU count.", advanced: true },
      { key: "memoryGb", label: "Memory (GB)", kind: "number", description: "Override the plan's memory.", advanced: true },
      { key: "diskGb", label: "Local disk (GB)", kind: "number", description: "Override the plan's local disk.", advanced: true },
      { key: "volumeGb", label: "Attached volume (GB)", kind: "number", default: 0, min: 0, description: "Extra block storage attached to the server (billed per GB-month)." },
      { key: "trafficTb", label: "Included traffic (TB/month)", kind: "number", description: "Override the plan's included outbound traffic.", advanced: true },
      { key: "bandwidthGbps", label: "Network (Gbit/s)", kind: "number", description: "Override the NIC / uplink bandwidth (home labs: your upload speed).", advanced: true },
      { key: "monthlyPrice", label: "Monthly price (USD)", kind: "number", description: "Override the plan price (negotiated, reserved or amortised hardware).", advanced: true },
      { key: "overagePerTb", label: "Traffic overage (USD/TB)", kind: "number", description: "Override the provider's price for traffic beyond the quota.", advanced: true },
      { key: "dedicatedCpu", label: "Dedicated CPU (custom plan)", kind: "boolean", default: false, description: "For custom plans: dedicated cores rather than shared vCPUs.", advanced: true },
      { key: "gpuGb", label: "GPU memory (custom plan)", kind: "number", default: 0, min: 0, description: "For custom plans: GPU memory in GB.", advanced: true },
      { key: "provider", label: "Provider (custom plan)", kind: "string", default: "custom", description: "For custom plans: provider name (servers of one provider share private networks).", advanced: true },
      { key: "cpuEfficiency", label: "CPU efficiency", kind: "ratio", default: 1, uncertainty: 0.12, description: "Share of the nominal core speed you really get (shared vCPUs already count 85%). Monte Carlo samples noisy-neighbour variance.", advanced: true },
      { key: "systemCpu", label: "Reserved for the OS (vCPU)", kind: "number", default: 0.25, min: 0, description: "Kernel, Docker daemon, sshd, agents.", advanced: true },
      { key: "systemMemoryGb", label: "Reserved for the OS (GB)", kind: "number", default: 0.75, min: 0, description: "Kernel, page tables, Docker daemon, agents.", advanced: true },
      { key: "providerBackups", label: "Provider backups", kind: "boolean", default: false, description: "Provider snapshot backups (Hetzner/DO +20% of the server price). Same provider, so not an offsite copy." },
      { key: "privateNetwork", label: "Private network", kind: "string", default: "default", description: "Servers of the same provider on the same private network exchange traffic for free and privately." },
      { key: "location", label: "Location", kind: "string", default: "", description: "Datacenter code (nbg1, fsn1, fra1...). Empty: the provider's default." },
      { key: "os", label: "Operating system", kind: "enum", default: "ubuntu-24.04", options: ["ubuntu-24.04", "debian-12", "debian-13", "rocky-9"], description: "Image used by the generated bootstrap." },
      { key: "sla", label: "Availability", kind: "ratio", default: 0.999, description: "Expected availability of one server (hardware, network, maintenance), used for estimates." },
      {
        key: "mtbf",
        label: "Mean time between failures",
        kind: "duration",
        default: "0s",
        description: "Random server failures in Monte Carlo runs (0 = only scripted incidents). Takes every resident down.",
        advanced: true,
      },
      { key: "restartTime", label: "Recovery time", kind: "duration", default: "15m", description: "Downtime after a failure (reboot, host migration, restore).", advanced: true },
      opsHours(1),
      costFactorParam,
    ],
    failureModes: [
      fm("noisy-neighbour", "CPU contention", "Every resident slows down when one of them (or the hypervisor) takes the cores", "Spread residents, use dedicated vCPU plans, set container CPU limits"),
      fm("oom", "Out of memory", "The kernel OOM killer terminates the largest container; it restarts and is killed again", "Memory limits per container, a bigger plan, or move a resident"),
      fm("disk-full", "Disk full", "Databases stop accepting writes, logs stop, containers crash", "Retention limits, attached volumes, alerts at 80%"),
      fm("host-down", "Server outage", "Everything on the server is down until it is rebooted or rebuilt", "A second server for stateful replicas, offsite backups, rehearsed rebuild"),
    ],
    priceKeys: ["hetzner.cx33.month", "hetzner.cloud_cx.overage.tb"],
    model: {
      host: { spec: (p, prices) => hostSpec(p, prices) },
      poolHourly: (p, prices) => hostSpec(p, prices).monthly / HOURS_PER_MONTH,
    },
  }),
  defineType({
    type: "hosting.platform",
    family: "hosting",
    kind: "pool",
    title: "Deploy platform",
    description:
      "How containers get onto your servers: Docker Compose, a self-hosted PaaS (Coolify, Dokploy, CapRover) or a lightweight Kubernetes (k3s). It moves no data; it costs resources on its server and hands-on time.",
    examples: ["Docker Compose", "Coolify", "Dokploy", "CapRover", "Dokku", "Kamal", "Portainer", "k3s", "Docker Swarm", "Nomad"],
    icon: "layout-grid",
    params: [
      { key: "role", label: "Kind", kind: "enum", default: "compose", options: ["compose", "paas", "kubernetes", "swarm", "nomad", "deploy_tool"], description: "compose: plain Docker Compose. paas: web UI with git deploys and TLS. kubernetes: k3s/MicroK8s. deploy_tool: runs from your laptop/CI (Kamal)." },
      { key: "autoscaling", label: "Autoscaling", kind: "boolean", default: false, description: "Whether the platform can add replicas by itself (Kubernetes HPA, Nomad autoscaler)." },
      opsHours(1),
      costFactorParam,
    ],
    failureModes: [fm("platform-upgrade", "Platform upgrade breaks deploys", "Deploys fail or the dashboard is down after an upgrade", "Pin versions, upgrade on a schedule, keep compose files as the source of truth")],
    model: {},
  }),
  defineType({
    type: "network.proxy",
    family: "network",
    kind: "server",
    title: "Reverse proxy / load balancer",
    description:
      "Terminates TLS and routes requests to services: Caddy, NGINX, Traefik, HAProxy on your servers, or a provider load balancer. Capacity is cores × requests per core, with TLS handshakes costing extra; responses leave through it as egress.",
    examples: ["Caddy", "NGINX", "Traefik", "HAProxy", "Envoy", "Hetzner Load Balancer", "AWS ALB", "Cloudflare Tunnel"],
    icon: "split",
    ports: ["errors"],
    params: [
      { key: "instances", label: "Instances", kind: "integer", default: 1, min: 1, description: "Proxy instances (2+ behind a floating IP or DNS for failover).", tunable: { min: 1, max: 8, step: 1 } },
      { key: "cores", label: "Cores per instance", kind: "number", default: 1, min: 0.25, description: "CPU cores each instance may use." },
      { key: "requestsPerCore", label: "Requests/s per core", kind: "rate", default: "8k/s", uncertainty: 0.4, description: "Proxied requests one core sustains (small responses, keep-alive). NGINX/HAProxy ~10-20k/s, Caddy/Traefik ~5-10k/s." },
      { key: "tlsHandshakeShare", label: "New TLS sessions", kind: "ratio", default: 0.1, description: "Share of requests opening a new TLS session (a full handshake costs ~5 requests of CPU)." },
      { key: "latency", label: "Added latency", kind: "duration", default: "1ms", description: "Proxy hop latency." },
      { key: "responseSize", label: "Response size", kind: "size", default: "15KB", description: "Average response body sent back to clients (outbound traffic)." },
      { key: "tls", label: "TLS termination", kind: "boolean", default: true, description: "Terminates HTTPS (automatic certificates with Caddy/Traefik, certbot with NGINX)." },
      { key: "rateLimit", label: "Rate limit", kind: "rate", default: 0, description: "Requests/s admitted (0 = none); excess gets 429.", advanced: true },
      ...[
        { key: "buffer", label: "Input buffer", kind: "duration", default: "2s", description: "Connection backlog in seconds of capacity.", advanced: true },
        { key: "onFull", label: "When buffer is full", kind: "enum", default: "drop", options: ["backpressure", "drop"], description: "Proxies shed load (503) rather than queue.", advanced: true },
        { key: "errorRate", label: "Upstream error rate", kind: "ratio", default: 0, description: "Share of requests failing upstream." },
        { key: "selectivity", label: "Forwarded / received", kind: "ratio", default: 1, description: "Requests forwarded to the backends per request received (caching in the proxy < 1)." },
        { key: "mtbf", label: "Mean time between failures", kind: "duration", default: "0s", description: "Random crashes in Monte Carlo runs.", advanced: true },
        { key: "restartTime", label: "Restart time", kind: "duration", default: "5s", description: "Downtime after a crash.", advanced: true },
      ] as ParamDef[],
      costFactorParam,
    ],
    failureModes: [
      fm("cert-expiry", "Certificate expiry", "Browsers reject the site when renewal fails (DNS change, rate limits, blocked port 80)", "Automatic ACME (Caddy/Traefik), alert on certificate age"),
      fm("single-proxy", "Single entry point", "The proxy's server going down takes the whole site down", "Two proxies with a floating IP, or a provider load balancer"),
    ],
    priceKeys: ["aws.fargate.vcpu_hour", "aws.fargate.gb_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "instances", 1)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "instances", 1));
        const per = num(p, "cores", 1) * num(p, "requestsPerCore", 8000) / (1 + 4 * num(p, "tlsHandshakeShare", 0.1));
        let cap = n * per;
        let limitedBy = `${n} instance(s) × ${num(p, "cores", 1)} core(s)`;
        const rl = num(p, "rateLimit", 0);
        if (rl > 0 && rl < cap) {
          cap = rl;
          limitedBy = "rate limit";
        }
        return { recordsPerSec: cap, servers: Math.max(1, Math.round(n * num(p, "cores", 1) * 64)), serviceTime: (n * num(p, "cores", 1) * 64) / Math.max(1, n * per), perInstance: per, instances: n, limitedBy };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.001), cv: 0.5 }),
      hourly: (p, s) => s.instances * containerHourly(num(p, "cores", 1), 0.5, priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices)),
      responseBytes: (p, records) => records * num(p, "responseSize", 15000),
    },
  }),
  defineType({
    type: "network.cdn",
    family: "network",
    kind: "server",
    title: "CDN / edge cache",
    description:
      "Serves cached responses from the edge: only cache misses reach your servers, which cuts their load and their outbound traffic. Billed per GB delivered and per request (some plans are flat).",
    examples: ["Cloudflare", "Bunny CDN", "CloudFront", "Fastly", "Cloud CDN", "Azure Front Door"],
    icon: "globe",
    external: true,
    params: [
      { key: "selectivity", label: "Cache miss ratio", kind: "ratio", default: 0.2, uncertainty: 0.3, description: "Share of requests forwarded to the origin (1 - cache hit ratio)." },
      { key: "responseSize", label: "Response size", kind: "size", default: "40KB", description: "Average response delivered to clients." },
      { key: "latency", label: "Edge latency", kind: "duration", default: "15ms", description: "Latency added for requests forwarded to the origin." },
      { key: "errorRate", label: "Error rate", kind: "ratio", default: 0, description: "Share of requests failing at the edge.", advanced: true },
      { key: "onFull", label: "When buffer is full", kind: "enum", default: "drop", options: ["backpressure", "drop"], description: "Edges do not queue.", advanced: true },
      costFactorParam,
    ],
    failureModes: [fm("cache-bust", "Cache stampede", "A purge or a cache-key change sends all traffic to the origin at once", "Stale-while-revalidate, origin shield, warm critical paths")],
    priceKeys: ["cdn.delivery.gb", "cdn.requests.per_10k"],
    model: {
      latency: (p) => ({ mean: num(p, "latency", 0.015), cv: 0.5 }),
      usage: (p, u) => (u.records * num(p, "responseSize", 40000) / 1e9) * priceOf("cdn.delivery.gb", u.prices) + (u.records / 1e4) * priceOf("cdn.requests.per_10k", u.prices),
    },
  }),
  defineType({
    type: "ops.service",
    family: "ops",
    kind: "pool",
    title: "Ops tool",
    description:
      "Operational tooling around the data path: monitoring, logs, uptime checks, VPN, secrets, identity, git and CI. It moves no records; self-hosted it uses server resources and hands-on time, as SaaS it costs a fee. Reviews check that the essentials exist.",
    examples: ["Prometheus + Grafana", "Uptime Kuma", "Loki", "WireGuard", "Tailscale", "Vault", "Keycloak", "Gitea", "CrowdSec"],
    icon: "wrench",
    params: [
      { key: "role", label: "Role", kind: "enum", default: "monitoring", options: [...ROLES], description: "What the tool provides (reviews look for monitoring, uptime, alerting, vpn and backups)." },
      { key: "seats", label: "Users / seats", kind: "integer", default: 5, min: 0, description: "People using it (documentation, seat-priced SaaS)." },
      opsHours(0.5),
      costFactorParam,
    ],
    failureModes: [fm("blind", "Monitoring on the monitored server", "When the server dies, the alert that should tell you dies with it", "Run uptime checks from another provider or a SaaS")],
    model: {},
  }),
  defineType({
    type: "ops.backup",
    family: "ops",
    kind: "batch",
    title: "Backup job",
    description:
      "Scheduled backup of a database or volume to another location. Each run copies the changed data (deduplicated) over the server's uplink; RPO is the schedule interval plus the run time, RTO is provisioning plus the restore at restore bandwidth.",
    examples: ["restic", "BorgBackup", "Kopia", "pgBackRest", "WAL-G", "Litestream", "rclone", "Velero"],
    icon: "archive-restore",
    params: [
      { key: "of", label: "Protects", kind: "ref", default: "", description: "Component whose data is backed up (database, volume, object store, or a whole server)." },
      { key: "destination", label: "Destination", kind: "ref", default: "", refFamily: ["storage", "hosting"], description: "Object storage or server receiving the backups. Empty: offsite object storage priced at the backup storage price." },
      { key: "method", label: "Method", kind: "enum", default: "logical", options: ["logical", "physical", "snapshot", "files"], description: "logical: pg_dump/mysqldump. physical: base backup + WAL (point-in-time). snapshot: volume/filesystem snapshot. files: restic/borg of a directory." },
      { key: "dataSize", label: "Data size", kind: "size", description: "Size of the protected data (default: estimated from the protected component's disk).", derive: (self, lookup) => estimateDataSize(str(self, "of", ""), lookup) },
      { key: "changeRate", label: "Changed per run", kind: "ratio", default: 0.05, description: "Share of the data that changed since the previous run (deduplicated incremental)." },
      { key: "fullEvery", label: "Full backup every N runs", kind: "integer", default: 0, min: 0, description: "0 = forever-incremental (restic/borg/kopia dedupe); logical dumps are always full.", advanced: true },
      { key: "compression", label: "Stored / raw", kind: "ratio", default: 0.5, description: "Compression and deduplication of the stored copy." },
      { key: "throughput", label: "Upload throughput", kind: "byteRate", default: "60MB/s", uncertainty: 0.3, description: "Backup bandwidth (dump speed, uplink, destination ingest)." },
      { key: "restoreThroughput", label: "Restore throughput", kind: "byteRate", default: "120MB/s", uncertainty: 0.4, description: "Download + restore speed (pg_restore with indexes is often far slower than the network)." },
      { key: "provisionTime", label: "Rebuild time before restore", kind: "duration", default: "30m", description: "Time to get a replacement server ready (Terraform + bootstrap) before the restore starts." },
      { key: "walArchiving", label: "Continuous archiving (PITR)", kind: "boolean", default: false, description: "WAL/binlog shipping between runs: RPO drops to the archive interval." },
      { key: "archiveInterval", label: "Archive interval", kind: "duration", default: "60s", description: "Maximum data lost with continuous archiving.", advanced: true },
      { key: "keepDaily", label: "Keep daily", kind: "integer", default: 7, min: 0, description: "Daily snapshots retained." },
      { key: "keepWeekly", label: "Keep weekly", kind: "integer", default: 4, min: 0, description: "Weekly snapshots retained." },
      { key: "keepMonthly", label: "Keep monthly", kind: "integer", default: 6, min: 0, description: "Monthly snapshots retained." },
      { key: "encrypted", label: "Encrypted", kind: "boolean", default: true, description: "Client-side encryption (restic/borg/kopia encrypt by default)." },
      { key: "restoreTested", label: "Restore tested", kind: "boolean", default: false, description: "A restore drill runs regularly (untested backups are hopes)." },
      {
        key: "storagePrice",
        label: "Backup storage price",
        kind: "number",
        description: "USD per GB-month at the destination (default: from the destination product, else the backup storage price).",
        advanced: true,
        derive: (self, lookup) => {
          const dest = lookup(str(self, "destination", ""));
          if (!dest) return undefined;
          if (dest.type.model.host) return 0;
          return dest.type.model.log?.storagePrice(dest.params, dest.prices);
        },
      },
      ...batchParams({ schedule: "0 3 * * *", retries: 2, failureRate: 0.01, selectivity: 1, sizeFactor: 1 }).filter((d) => d.key !== "selectivity" && d.key !== "sizeFactor" && d.key !== "orchestrator"),
    ],
    failureModes: [
      fm("silent-failure", "Silent backup failures", "The job has failed for weeks and nobody noticed until the restore", "Alert on backup age, push a heartbeat (healthchecks.io), restore drills"),
      fm("same-blast-radius", "Backup in the same blast radius", "The server, account or provider incident that loses the data also loses the backup", "Offsite destination, another provider, immutable/append-only repositories"),
    ],
    priceKeys: ["backup.storage.gb_month"],
    model: {
      batch: {
        work: (p) => {
          const run = backupRunBytes(p);
          return { seconds: run / Math.max(1, num(p, "throughput", 60e6)), overhead: 30, scannedBytes: 0 };
        },
        runCost: (p, _seconds, prices) => {
          const stored = backupStoredBytes(p);
          const price = typeof p.storagePrice === "number" ? num(p, "storagePrice") : priceOf("backup.storage.gb_month", prices);
          const runsPerMonth = 30;
          return ((stored / 1e9) * price) / runsPerMonth;
        },
      },
    },
  }),
];

/** Bytes one backup run copies. */
export function backupRunBytes(p: Params): number {
  const size = num(p, "dataSize", 20e9);
  const method = str(p, "method", "logical");
  if (method === "logical") return size;
  return size * Math.min(1, Math.max(0.001, num(p, "changeRate", 0.05)));
}

/** Bytes held at the destination: one full copy plus retained increments (or retained full dumps). */
export function backupStoredBytes(p: Params): number {
  const size = num(p, "dataSize", 20e9);
  const keep = Math.max(1, num(p, "keepDaily", 7) + num(p, "keepWeekly", 4) + num(p, "keepMonthly", 6));
  const c = num(p, "compression", 0.5);
  if (str(p, "method", "logical") === "logical") return size * keep * c;
  return (size + size * num(p, "changeRate", 0.05) * (keep - 1)) * c;
}

function estimateDataSize(of: string, lookup: (id: string) => { typeId: string; params: Params; type: ComponentType; prices: PriceOverrides } | undefined): number | undefined {
  if (!of) return undefined;
  const t = lookup(of);
  if (!t) return undefined;
  const p = t.params;
  if (typeof p.hostDisk === "number" && p.hostDisk > 0) return p.hostDisk * 1e9 * 0.6;
  if (typeof p.storageGb === "number" && p.storageGb > 0) return p.storageGb * 1e9 * 0.6;
  if (typeof p.initialSize === "number" && p.initialSize > 0) return p.initialSize;
  if (t.type.model.host) {
    const s = hostSpec(p);
    return s.diskGb * 1e9 * 0.5;
  }
  const prof = t.type.selfHost;
  if (prof) {
    const r = prof.resources(p);
    if (r.diskGb > 0) return r.diskGb * 1e9 * 0.6;
  }
  return undefined;
}

export const OPS_ROLES = ROLES;
