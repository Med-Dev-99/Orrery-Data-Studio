import { getPreset, num, priceOf, str, type Params } from "../catalog";
import { getHostLine, plansOfLine, type HostPlan } from "../catalog/hostplans";
import type { ArchitectureSpec, ComponentSpec, RawParamValue, ResolvedArchitecture, ResolvedComponent } from "../spec/types";
import { cloneSpec } from "../spec/yaml";
import { resolveArchitecture } from "../spec/resolve";
import { availableCpu, availableMemory, residentDisk, residentResources } from "../hosting/model";
import { formatBytes, formatDuration, formatMoney, formatNumber, formatPct } from "../units";
import { analyze } from "./analytic";
import { review, scaleFix } from "./review";
import { buildTopology } from "../engine/graph";
import { guarantees, GUARANTEE_LABELS } from "./guarantees";

// ================================================================== cloud exit: managed design → self-hosted twin

export type ExitProvider = "hetzner" | "digitalocean" | "ovh" | "bare_metal";

interface ProviderProfile {
  title: string;
  /** Plan lines for stateless/edge servers and for data servers (dedicated cores), and the line for very large tiers. */
  appLine: string;
  dataLine: string;
  bigLine: string;
  objectStorage?: string;
  location?: string;
}

export const EXIT_PROVIDERS: Record<ExitProvider, ProviderProfile> = {
  hetzner: { title: "Hetzner", appLine: "hetzner.cloud_cx", dataLine: "hetzner.cloud_ccx", bigLine: "hetzner.dedicated", objectStorage: "hetzner.object_storage", location: "fsn1" },
  digitalocean: { title: "DigitalOcean", appLine: "digitalocean.droplet", dataLine: "digitalocean.droplet_gp", bigLine: "digitalocean.droplet_gp", objectStorage: "digitalocean.spaces" },
  ovh: { title: "OVHcloud", appLine: "ovh.vps", dataLine: "ovh.vps", bigLine: "ovh.vps" },
  bare_metal: { title: "own hardware", appLine: "self.bare_metal", dataLine: "self.bare_metal", bigLine: "self.bare_metal" },
};

/** Server preset (the component type) for a plan: the line id, except own hardware. */
const lineType = (plan: HostPlan) => (plan.line === "self.bare_metal" ? (plan.id === "self.mini_pc" ? "self.homelab" : "self.colocation") : plan.line);

type Tier = "edge" | "app" | "data";

interface Mapping {
  to: string;
  /** Params to set on the replacement (base-type changes need translated sizing). */
  params?: (p: Params, c: ResolvedComponent) => Record<string, RawParamValue>;
  /** Params of the old type that do not exist on the new one. */
  dropParams?: boolean;
  note?: string;
}

const SNOWFLAKE_CREDITS: Record<string, number> = { XS: 1, S: 2, M: 4, L: 8, XL: 16, "2XL": 32, "3XL": 64, "4XL": 128 };

/** Self-hosted replacement per base type (same behaviour model where possible). */
const EXIT_MAP: Record<string, Mapping> = {
  "ingest.elt": { to: "airbyte.oss" },
  "ingest.firehose": { to: "kafka_connect.s3_sink" },
  "ingest.gateway": { to: "kong" },
  "ingest.router": { to: "redpanda.connect" },
  "stream.kafka": { to: "apache.kafka" },
  "stream.kinesis": { to: "apache.kafka", dropParams: true, params: (p) => ({ partitions: Math.max(3, num(p, "shards", 4)), brokers: 3, retention: num(p, "retention", 86400) }), note: "Kinesis shards become Kafka partitions" },
  "stream.pubsub": { to: "apache.kafka", dropParams: true, params: (p) => ({ partitions: 12, brokers: 3, retention: num(p, "retention", 7 * 86400) }), note: "Pub/Sub topics become Kafka topics" },
  "queue.sqs": { to: "rabbitmq" },
  "compute.flink": { to: "apache.flink", params: () => ({ platform: "self_hosted" }) },
  "compute.spark_streaming": { to: "apache.spark_streaming" },
  "compute.k8s_service": { to: "docker.container" },
  "compute.lambda": {
    to: "docker.container",
    dropParams: true,
    note: "functions become an autoscaled container service",
    params: (p) => {
      const batch = Math.max(1, num(p, "batchSize", 1));
      const perRecord = (num(p, "duration", 0.1) + num(p, "perRecordTime", 0) * batch) / batch;
      const conc = Math.max(1, num(p, "concurrencyLimit", 100));
      const replicas = Math.max(2, Math.min(50, Math.ceil(conc / 16)));
      return { serviceTime: Math.max(0.0005, perRecord), concurrencyPerReplica: 16, replicas, autoscale: true, minReplicas: 2, maxReplicas: replicas * 2, cpu: 1, memory: Math.max(0.5, Math.round((num(p, "memory", 1.024e9) / 1e9) * 10) / 10) };
    },
  },
  "batch.spark": { to: "apache.spark" },
  "batch.dbt_model": { to: "dbt.core" },
  "storage.postgres": { to: "postgres.self_hosted" },
  "storage.redis": { to: "valkey" },
  "storage.clickhouse": { to: "clickhouse" },
  "storage.nosql": { to: "scylladb", params: () => ({ billing: "nodes", nodes: 3 }), note: "ScyllaDB (Alternator is DynamoDB-compatible)" },
  "storage.search": { to: "opensearch" },
  "storage.vector": { to: "qdrant.self_hosted" },
  "storage.warehouse_table": { to: "apache.iceberg", dropParams: true, note: "warehouse tables become Iceberg tables on object storage" },
  "warehouse.snowflake": {
    to: "trino",
    dropParams: true,
    note: "Trino on Iceberg replaces the warehouse",
    params: (p) => {
      const credits = (SNOWFLAKE_CREDITS[str(p, "size", "S").toUpperCase()] ?? 2) * Math.max(1, num(p, "minClusters", 1));
      return { units: Math.max(2, Math.ceil(credits / 2) + 1), maxUnits: Math.max(2, Math.ceil(credits / 2) + 1) * 2 };
    },
  },
  "warehouse.bigquery": { to: "trino", dropParams: true, note: "Trino on Iceberg replaces BigQuery", params: (p) => ({ units: Math.max(2, Math.ceil(num(p, "baselineSlots", 100) / 100) + 1), maxUnits: Math.max(4, Math.ceil(num(p, "maxSlots", 400) / 100)) }) },
  "warehouse.databricks_sql": { to: "trino", dropParams: true, note: "Trino on Iceberg replaces Databricks SQL", params: () => ({ units: 3, maxUnits: 6 }) },
  "warehouse.query_engine": { to: "trino" },
  "orchestrator.airflow": { to: "apache.airflow", params: () => ({ platform: "self_hosted" }) },
  "orchestrator.dagster": { to: "dagster" },
  "serving.bi_dashboard": { to: "metabase" },
  "governance.pii_masking": { to: "presidio" },
  "governance.dq_check": { to: "great_expectations" },
  "governance.catalog": { to: "openmetadata" },
  "network.proxy": { to: "caddy" },
};

/** Types that stay where they are (external SaaS, CDNs, LLM APIs) in a cloud exit. */
const KEEP = new Set(["serving.alerts", "serving.reverse_etl", "compute.llm_enrichment", "network.cdn"]);

export interface ExitChange {
  component: string;
  label: string;
  action: "replaced" | "placed" | "kept" | "added";
  from?: string;
  to?: string;
  host?: string;
  note?: string;
}

export interface ExitServer {
  id: string;
  tier: Tier;
  plan: string;
  title: string;
  monthly: number;
  residents: string[];
  cpu: number;
  memGb: number;
  diskGb: number;
}

export interface CloudExitResult {
  provider: ExitProvider;
  spec: ArchitectureSpec;
  changes: ExitChange[];
  servers: ExitServer[];
  notes: string[];
}

export interface CloudExitOptions {
  provider?: ExitProvider;
  /** USD per hour of ops work priced in the TCO of both designs (default: the spec's, else 75). */
  labourRate?: number;
  scenario?: string;
  /** Monitoring, uptime checks, VPN and offsite backups (default true). */
  operations?: boolean;
}

const tierOf = (c: ResolvedComponent): Tier => {
  if (c.profile?.public || c.type.family === "network" || c.typeId === "ingest.gateway") return "edge";
  if (c.type.stateful || c.type.kind === "log" || c.type.family === "storage" || c.type.family === "warehouse") return "data";
  return "app";
};

/**
 * Builds the self-hosted twin of a design on one provider: every managed product with a self-hosted equivalent is
 * swapped for it (same behaviour model where possible), placed on edge / app / data servers sized from today's peak
 * load with headroom, and the operations a self-hosted platform needs are added (monitoring, external uptime
 * checks, a VPN for admin access, offsite backups of every store). External SaaS (alerting, LLM APIs, CDNs) stays.
 */
export function cloudExit(arch: ResolvedArchitecture, opts: CloudExitOptions = {}): CloudExitResult {
  const provider = opts.provider ?? "hetzner";
  const prof = EXIT_PROVIDERS[provider];
  const spec = cloneSpec(arch.spec);
  spec.name = `${arch.name}-${provider}`;
  spec.description = `${arch.spec.description ?? arch.name} — self-hosted on ${prof.title} (generated by preflight exit).`;
  spec.settings = { ...(spec.settings ?? {}), labourRate: opts.labourRate ?? (arch.settings.labourRate || 75) };
  const changes: ExitChange[] = [];
  const notes: string[] = [];
  const peak = analyze(arch, { scenario: opts.scenario, load: "peak" });

  // 1. swap types
  const placeable: string[] = [];
  for (const c of arch.components) {
    const cs = spec.components[c.id];
    if (c.type.kind === "source") continue;
    // Servers you already run, and what runs on them, stay where they are.
    if (c.type.model.host || c.host) continue;
    if (c.type.family === "ops" || c.type.family === "hosting") {
      if (c.profile && !c.host) placeable.push(c.id);
      continue;
    }
    if (KEEP.has(c.typeId) || c.preset?.cloud === "saas" && !EXIT_MAP[c.typeId]) {
      changes.push({ component: c.id, label: c.label, action: "kept", from: c.typeRef, note: "external service" });
      continue;
    }
    const selfAlready = c.profile && (c.preset ? c.preset.cloud === "self" : true);
    if (c.typeId === "storage.s3" || c.typeId === "storage.iceberg") {
      if (c.typeId === "storage.s3" && c.preset?.cloud !== "self") {
        const to = prof.objectStorage ?? "garage";
        replace(cs, to, false);
        changes.push({ component: c.id, label: c.label, action: "replaced", from: c.typeRef, to, note: prof.objectStorage ? "provider object storage" : "self-hosted S3-compatible store" });
        if (!prof.objectStorage) placeable.push(c.id);
      } else if (c.typeId === "storage.iceberg") {
        changes.push({ component: c.id, label: c.label, action: "kept", from: c.typeRef, note: `table format kept; files move to ${prof.objectStorage ? getPreset(prof.objectStorage)?.title : "self-hosted object storage"}` });
      }
      continue;
    }
    if (selfAlready) {
      placeable.push(c.id);
      continue;
    }
    const m = EXIT_MAP[c.typeId];
    if (!m) {
      changes.push({ component: c.id, label: c.label, action: "kept", from: c.typeRef, note: "no self-hosted equivalent: stays managed (hybrid)" });
      continue;
    }
    replace(cs, m.to, !!m.dropParams, m.params?.(c.params, c));
    changes.push({ component: c.id, label: c.label, action: "replaced", from: c.typeRef, to: m.to, note: m.note });
    placeable.push(c.id);
  }
  // Iceberg / warehouse-table files live on the provider's object storage: price them there.
  if (prof.objectStorage) {
    const os = getPreset(prof.objectStorage)!;
    const key = Object.entries(os.prices ?? {}).find(([k]) => k === "aws.s3.standard.gb_month")?.[1];
    if (key && arch.components.some((c) => c.typeId === "storage.iceberg" || c.typeId === "storage.warehouse_table")) {
      spec.settings.prices = { ...(spec.settings.prices ?? {}), "aws.s3.standard.gb_month": priceOf(key), "aws.s3.put.per_1k": 0, "aws.s3.get.per_1k": 0 };
      notes.push(`Table files are priced at ${os.title} rates (${formatMoney(priceOf(key), "USD")}/GB-month).`);
    }
  }

  if (!changes.some((c) => c.action === "replaced") && !placeable.some((id) => arch.byId.get(id)?.type.family !== "ops")) {
    return { provider, spec: cloneSpec(arch.spec), changes: [], servers: [], notes: [`${arch.name} has no managed component with a self-hosted equivalent: nothing to move.`] };
  }

  // 2. operations a self-hosted platform needs
  const ops = opts.operations !== false;
  const add = (id: string, cs: ComponentSpec, note: string) => {
    let k = id;
    let i = 2;
    while (spec.components[k]) k = `${id}_${i++}`;
    spec.components[k] = cs;
    changes.push({ component: k, label: cs.label ?? k, action: "added", to: cs.type, note });
    return k;
  };
  if (ops) {
    const hasType = (pred: (t: string) => boolean) => Object.values(spec.components).some((x) => pred(x.type));
    if (!hasType((t) => t === "prometheus.self_hosted" || t === "victoriametrics")) placeable.push(add("prometheus", { type: "prometheus.self_hosted", label: "Prometheus" }, "metrics and alerting"));
    if (!hasType((t) => t === "grafana.oss")) placeable.push(add("grafana", { type: "grafana.oss", label: "Grafana" }, "dashboards"));
    if (!hasType((t) => ["betterstack", "uptimerobot", "healthchecks"].includes(t))) add("uptime", { type: "betterstack", label: "Uptime checks" }, "external uptime checks (outside your servers)");
    if (!hasType((t) => ["tailscale", "wireguard", "headscale", "netbird"].includes(t))) add("vpn", { type: "tailscale", label: "Admin VPN" }, "private SSH and admin access");
  }

  // 3. producers on the internet reach private servers through an edge proxy (TLS termination, TCP pass-through)
  const flows = spec.flows ?? [];
  const direct = arch.flows.filter((f) => {
    const src = arch.byId.get(f.from)!;
    const to = arch.byId.get(f.to)!;
    return src.type.kind === "source" && !!src.type.model.source!.inbound && placeable.includes(to.id) && to.type.kind !== "batch" && to.type.family !== "network" && to.typeId !== "ingest.gateway";
  });
  for (const target of [...new Set(direct.map((f) => f.to))]) {
    const edge = add(`${target}_edge`, { type: "haproxy", label: `Edge for ${arch.byId.get(target)!.label}`, params: { responseSize: "200B" } }, "TLS/TCP front door: producers no longer reach a data server directly");
    placeable.push(edge);
    const newFlows: typeof flows = [];
    let rewired = false;
    let link = false;
    for (const f of flows) {
      const ends = typeof f === "string" ? undefined : f;
      if (ends && ends.to === target && direct.some((d) => d.from === ends.from.split(".")[0] && d.to === target)) {
        newFlows.push({ ...ends, to: edge });
        rewired = true;
        link = true;
        continue;
      }
      if (typeof f === "string" && direct.some((d) => d.to === target && f.includes(d.from))) {
        const segs = f.split("->").map((x) => x.trim());
        const out: string[] = [];
        for (let i = 0; i < segs.length; i++) {
          out.push(segs[i]);
          if (i + 1 < segs.length && direct.some((d) => d.from === segs[i].split(".")[0] && d.to === segs[i + 1] && d.to === target)) {
            out.push(edge);
            rewired = true;
          }
        }
        newFlows.push(out.join(" -> "));
        continue;
      }
      newFlows.push(f);
    }
    if (rewired) {
      if (link) newFlows.push(`${edge} -> ${target}`);
      spec.flows = newFlows;
      flows.splice(0, flows.length, ...newFlows);
    }
  }

  // 4. resolve without servers to size residents
  const unplaced: ArchitectureSpec = { ...spec, components: {} };
  for (const [k, v] of Object.entries(spec.components)) {
    const { host: _h, ...rest } = v;
    const params = { ...(v.params ?? {}) };
    delete params.host;
    unplaced.components[k] = { ...rest, params };
  }
  const draft = resolveArchitecture(unplaced);
  if (!draft.arch) throw new Error(`could not build the self-hosted design: ${draft.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`).join("; ")}`);
  const da = draft.arch;
  const dpeak = analyze(da, { scenario: opts.scenario, load: "peak" });
  const davg = analyze(da, { scenario: opts.scenario, load: "avg" });
  // Batch jobs sized for an elastic cloud cluster: on fixed hardware, use fewer executors when the schedule allows.
  for (const id of placeable) {
    const c = da.byId.get(id);
    if (!c || c.typeId !== "batch.spark") continue;
    const ex = num(c.params, "executors", 0);
    const b = dpeak.batch.find((x) => x.id === id);
    if (!b || ex <= 8) continue;
    const deadline = da.slos.find((x) => x.type === "deadline" && x.target === id);
    const slowed = b.duration * (ex / 8);
    const startOfDay = b.start % 86400;
    const ok = deadline ? startOfDay + slowed <= deadline.threshold - 1800 : slowed <= b.period / 4;
    if (ok) {
      spec.components[id].params = { ...(spec.components[id].params ?? {}), executors: 8 };
      notes.push(`${c.label}: ${ex} → 8 executors to fit a fixed server (runs ~${formatDuration(slowed)} instead of ${formatDuration(b.duration)}${deadline ? `, still before ${deadline.name}` : ""}).`);
    }
  }
  // Replacements sized for the cloud product can be too small as self-run software: scale them to the headroom target.
  const dtopo = buildTopology(da);
  for (const id of placeable) {
    const c = da.byId.get(id);
    const n = dpeak.byId.get(id);
    if (!c || !n || !(n.rho >= da.settings.headroom) || !Number.isFinite(n.rho)) continue;
    const fix = scaleFix(da, dtopo, c, n, Math.min(0.6, da.settings.headroom));
    for (const p of fix?.patches ?? []) {
      if (p.op !== "setParam" || !spec.components[p.component]) continue;
      spec.components[p.component].params = { ...(spec.components[p.component].params ?? {}), [p.param]: p.value as RawParamValue };
      notes.push(`${c.label}: ${p.param} → ${String(p.value)} (it would run at ${formatPct(n.rho)} at peak as configured).`);
    }
  }
  const sized = resolveArchitecture({ ...unplaced, components: Object.fromEntries(Object.entries(unplaced.components).map(([k, v]) => [k, { ...v, params: { ...(spec.components[k]?.params ?? {}), host: undefined as unknown as RawParamValue } }]).map(([k, v]) => {
    const cs = v as ComponentSpec;
    const params = { ...(cs.params ?? {}) };
    delete params.host;
    return [k, { ...cs, params }];
  })) }).arch ?? da;
  const speak = sized === da ? dpeak : analyze(sized, { scenario: opts.scenario, load: "peak" });
  const savg = sized === da ? davg : analyze(sized, { scenario: opts.scenario, load: "avg" });
  interface Item { id: string; tier: Tier; cpu: number; mem: number; disk: number; net: number }
  const items: Item[] = [];
  for (const id of placeable) {
    const c = sized.byId.get(id);
    // Per-server agents (VPN, intrusion prevention) are installed everywhere by the bootstrap, not packed.
    if (!c || !c.profile || (c.profile.hostAgent && c.type.family === "ops")) continue;
    const res = residentResources(c);
    const n = speak.byId.get(id);
    const rho = Math.min(1, Math.max(0.3, n?.rho ?? peak.byId.get(id)?.rho ?? 0.5));
    const d = residentDisk(c, savg.byId.get(id)?.bytesIn ?? 0);
    const tier = tierOf(c);
    // Edge servers carry their residents' traffic in and out of the NIC.
    const net = tier === "edge" ? 2 * (n?.bytesIn ?? 0) : 0;
    items.push({ id, tier, cpu: res.cpu * (c.type.kind === "pool" ? 0.5 : rho), mem: res.memGb, disk: d.usedGb + d.growthGbPerDay * 90, net });
  }
  // Small designs: edge and app share a server.
  const totalCpu = items.reduce((s, x) => s + x.cpu, 0);
  if (totalCpu < 6) for (const it of items) if (it.tier === "edge") it.tier = "app";

  // 5. first-fit decreasing per tier into the largest plan of the tier's line, then shrink each bin to the cheapest fit
  const servers: ExitServer[] = [];
  const fit = (line: string, cpu: number, mem: number, disk: number, net = 0): HostPlan | undefined => {
    const l = getHostLine(line);
    const volumes = !!l && l.volumeGbMonth > 0;
    return plansOfLine(line).find((p) => {
      const s = { ...serverSpecFor(p), vcpu: p.vcpu, memGb: p.memGb };
      return availableCpu(s) * 0.75 >= cpu && availableMemory(s) * 0.85 >= mem && (volumes || p.diskGb >= disk) && p.bandwidthGbps * 1.25e8 * 0.7 >= net;
    });
  };
  const tiers: Tier[] = ["edge", "app", "data"];
  for (const tier of tiers) {
    const its = items.filter((x) => x.tier === tier).sort((a, b) => b.mem - a.mem || b.cpu - a.cpu);
    if (!its.length) continue;
    const line = tier === "data" ? prof.dataLine : prof.appLine;
    const lines = [line, prof.bigLine];
    const bins: Item[][] = [];
    for (const it of its) {
      let placed = false;
      for (const b of bins) {
        const cpu = b.reduce((s, x) => s + x.cpu, 0) + it.cpu;
        const mem = b.reduce((s, x) => s + x.mem, 0) + it.mem;
        const disk = b.reduce((s, x) => s + x.disk, 0) + it.disk;
        const net = b.reduce((s, x) => s + x.net, 0) + it.net;
        if (lines.some((l) => fit(l, cpu, mem, disk, net))) {
          b.push(it);
          placed = true;
          break;
        }
      }
      if (!placed) bins.push([it]);
    }
    bins.forEach((b, i) => {
      const cpu = b.reduce((s, x) => s + x.cpu, 0);
      const mem = b.reduce((s, x) => s + x.mem, 0);
      const disk = b.reduce((s, x) => s + x.disk, 0);
      const net = b.reduce((s, x) => s + x.net, 0);
      const plan = fit(line, cpu, mem, disk, net) ?? fit(prof.bigLine, cpu, mem, disk, net) ?? plansOfLine(prof.bigLine).slice(-1)[0];
      const id = uniqueKey(spec, `${tier}_${i + 1}`);
      const l = getHostLine(plan.line);
      const volumeGb = l && l.volumeGbMonth > 0 && disk > plan.diskGb * 0.7 ? Math.ceil((disk * 1.3 - plan.diskGb * 0.7) / 10) * 10 : 0;
      const params: Record<string, RawParamValue> = { plan: plan.id, privateNetwork: arch.name };
      if (volumeGb > 0) params.volumeGb = volumeGb;
      if (prof.location) params.location = prof.location;
      spec.components[id] = { type: lineType(plan), label: `${tier}-${i + 1} (${plan.title})`, params };
      for (const it of b) spec.components[it.id] = { ...spec.components[it.id], host: id };
      servers.push({ id, tier, plan: plan.id, title: `${plan.provider} ${plan.title}`, monthly: plan.usdMonth, residents: b.map((x) => x.id), cpu, memGb: mem, diskGb: disk });
      changes.push({ component: id, label: `${tier}-${i + 1}`, action: "added", to: plan.id, note: `${b.length} service(s), ${cpu.toFixed(1)} vCPU / ${mem.toFixed(0)} GB at peak` });
    });
  }
  for (const ch of changes) if (ch.action !== "added" && ch.action !== "kept") ch.host = spec.components[ch.component]?.host;
  for (const id of placeable) {
    const ch = changes.find((x) => x.component === id);
    if (!ch && spec.components[id]?.host) changes.push({ component: id, label: arch.byId.get(id)?.label ?? id, action: "placed", from: arch.byId.get(id)?.typeRef, host: spec.components[id].host });
  }

  // 6. offsite backups for every store that holds data nobody can replay
  if (ops) {
    let offsite: string | undefined;
    for (const c of da.components) {
      const host = spec.components[c.id]?.host;
      if (!host || !c.profile || c.profile.backup === "none" || c.typeId === "storage.redis") continue;
      if (!(c.type.stateful || c.typeId === "storage.s3")) continue;
      if (c.type.family === "ops" || c.type.family === "governance") continue;
      if (!placeable.includes(c.id)) continue;
      if (Object.values(spec.components).some((x) => x.params?.of === c.id)) continue;
      offsite ??= add("offsite", { type: "backblaze.b2", label: "Offsite backups (B2)" }, "offsite backup destination (another provider)");
      const pg = c.typeId === "storage.postgres" && /postgres|timescale|supabase/.test(spec.components[c.id].type);
      add(`${c.id}_backup`, { type: pg ? "pgbackrest" : "restic", label: `${c.label} backup`, host, params: { of: c.id, destination: offsite, schedule: pg ? "0 */6 * * *" : "0 3 * * *", ...(pg ? { method: "physical", walArchiving: true } : {}), encrypted: true } }, pg ? "point-in-time recovery (base backups + WAL)" : "nightly encrypted snapshots");
    }
  }
  // Placements of backups must land on servers that exist.
  delete (spec as { layout?: unknown }).layout;
  notes.push(
    `Servers are sized for today's peak with 25% CPU and 15% memory headroom on ${prof.title}.`,
    "Replicas of one service share a server (cross-server replication is not modelled): add standbys for the databases you cannot lose for an hour.",
    `Ops work is priced at ${formatMoney(spec.settings.labourRate ?? 0, "USD")}/h in both designs, so the comparison is total cost of ownership.`,
  );
  return { provider, spec, changes, servers, notes };
}

function replace(cs: ComponentSpec, to: string, dropParams: boolean, params?: Record<string, RawParamValue>) {
  const keep: Record<string, RawParamValue> = {};
  if (!dropParams) Object.assign(keep, cs.params ?? {});
  else for (const k of ["errorRate", "selectivity", "sizeFactor", "valuePerHour", "writes", "schedule", "warehouse", "orchestrator", "retention", "initialSize", "mtbf"]) if (cs.params?.[k] !== undefined) keep[k] = cs.params[k] as RawParamValue;
  for (const k of ["platformFee", "costFactor", "host"]) delete keep[k];
  for (const [k, v] of Object.entries(params ?? {})) if (v === undefined || v === "") delete keep[k];
  else keep[k] = v;
  cs.type = to;
  cs.params = keep;
  cs.notes = [cs.notes, "Self-hosted replacement generated by preflight exit."].filter(Boolean).join(" ");
}

function serverSpecFor(p: HostPlan) {
  return { plan: p.id, provider: p.provider, vcpu: p.vcpu, cpuShare: p.dedicated ? 1 : 0.85, memGb: p.memGb, diskGb: p.diskGb, gpuGb: p.gpuGb ?? 0, trafficBytes: Infinity, bandwidth: 1e9, overagePerByte: 0, systemCpu: 0.25, systemMemGb: 0.75, network: "", sla: 0.999 };
}

function uniqueKey(spec: ArchitectureSpec, base: string): string {
  let k = base;
  let i = 2;
  while (spec.components[k]) k = `${base}_${i++}`;
  return k;
}

// ================================================================== migration plan between two designs

export type PhaseKind = "foundation" | "edge" | "compute" | "streaming" | "data" | "analytics" | "decommission";

export interface MigrationPhase {
  kind: PhaseKind;
  title: string;
  strategy: string;
  components: string[];
  /** Components of the current design retired in this phase. */
  retires: string[];
  effortHours: number;
  /** Bytes copied from the current design in this phase. */
  dataBytes: number;
  transferSeconds: number;
  startWeek: number;
  weeks: number;
  /** Current-design monthly cost retired, target-design monthly cost started. */
  retiresMonthly: number;
  startsMonthly: number;
  risks: string[];
}

export interface MigrationPlan {
  currency: string;
  current: { name: string; monthly: number; labour: number };
  target: { name: string; monthly: number; labour: number };
  monthlySavings: number;
  /** One-off: migration engineering + data egress. */
  oneOff: { labour: number; egress: number; egressWaivable: boolean; total: number };
  /** Extra spend while both designs run. */
  dualRunCost: number;
  durationWeeks: number;
  breakEvenMonth?: number;
  phases: MigrationPhase[];
  /** Month-by-month spend of staying vs migrating (cumulative). */
  timeline: Array<{ month: number; stay: number; migrate: number; cumulativeStay: number; cumulativeMigrate: number }>;
  savings: { months12: number; months24: number; months36: number };
  dataBytes: number;
  checks: { slosBefore: number; slosAfter: number; slos: Array<{ name: string; before: boolean; after: boolean }>; criticalFindings: string[]; guaranteeChanges: string[] };
  assumptions: string[];
  summary: string;
}

export interface MigrationOptions {
  scenario?: string;
  /** Engineers working on the migration (default 2). */
  engineers?: number;
  /** Productive migration hours per engineer and week (default 24). */
  hoursPerWeek?: number;
  /** USD per hour for migration and ops work (default: the target's labour rate, else 75). */
  labourRate?: number;
  /** Weeks the old component keeps running after cut-over, for rollback (default 2). */
  dualRunWeeks?: number;
  /** Effective transfer bandwidth for copying data, bytes/s (default 100 MB/s). */
  bandwidth?: number;
  /** Horizon of the timeline in months (default 36). */
  months?: number;
}

const EFFORT: Record<PhaseKind, number> = { foundation: 0, edge: 8, compute: 12, streaming: 24, data: 32, analytics: 40, decommission: 4 };

function phaseOf(c: ResolvedComponent): PhaseKind {
  const f = c.type.family;
  if (f === "hosting" || f === "ops") return "foundation";
  if (f === "network" || c.typeId === "ingest.gateway") return "edge";
  if (f === "stream" || c.typeId === "ingest.debezium" || c.typeId === "ingest.firehose" || c.typeId === "ingest.router") return "streaming";
  if (f === "warehouse" || f === "batch" || f === "orchestrator" || c.typeId === "storage.iceberg" || c.typeId === "storage.warehouse_table" || c.typeId === "serving.bi_dashboard" || c.typeId === "ingest.elt") return "analytics";
  if (c.type.stateful || f === "storage") return "data";
  return "compute";
}

const STRATEGY: Record<PhaseKind, { title: string; strategy: string }> = {
  foundation: { title: "Foundation", strategy: "Provision servers, private network, VPN, monitoring and backups; rehearse a restore before any data moves." },
  edge: { title: "Edge & ingestion", strategy: "Run the new proxies/gateways next to the old ones and shift traffic with DNS or load-balancer weights (1% → 10% → 100%)." },
  compute: { title: "Services & processing", strategy: "Deploy services in parallel, mirror traffic, compare outputs, then cut over one consumer at a time." },
  streaming: { title: "Streams", strategy: "Mirror topics (MirrorMaker 2 / Redpanda Connect), move consumers first with translated offsets, then producers; keep the old cluster read-only for rollback." },
  data: { title: "Data stores", strategy: "Bulk copy a snapshot, keep it in sync with logical replication or CDC, verify row counts and checksums, cut over writes in a short freeze." },
  analytics: { title: "Analytics", strategy: "Copy history, run old and new pipelines side by side for a full cycle, reconcile outputs (counts, sums, freshness), then switch dashboards." },
  decommission: { title: "Decommission", strategy: "Delete old resources after the rollback window, export final bills and audit logs." },
};

/** Data stored in a component that must be copied when it moves (bytes). */
export function storedBytes(c: ResolvedComponent, avgBytesIn: number): number {
  const k = c.type.kind;
  if (k === "log") {
    const lm = c.type.model.log!;
    const r = lm.retention(c.params);
    return (lm.initialBytes?.(c.params) ?? 0) + avgBytesIn * Math.min(Number.isFinite(r) ? r : 30 * 86400, 30 * 86400);
  }
  if (!c.type.stateful) return 0;
  const gb = num(c.params, "storageGb", 0) || (c.profile ? residentResources(c).diskGb : 0);
  return gb * 1e9;
}

/**
 * Migration from the current design to a target design: phases in dependency order with strategies, engineering
 * effort, data to copy, the months both designs run side by side, the one-off cost (engineering + egress), the
 * month-by-month spend of staying vs migrating, the break-even month, and what the target changes in SLOs, review
 * findings and delivery guarantees.
 */
export function planMigration(current: ResolvedArchitecture, target: ResolvedArchitecture, opts: MigrationOptions = {}): MigrationPlan {
  const engineers = Math.max(1, opts.engineers ?? 2);
  const hpw = opts.hoursPerWeek ?? 24;
  const rate = opts.labourRate ?? (target.settings.labourRate || current.settings.labourRate || 75);
  const dualWeeks = opts.dualRunWeeks ?? 2;
  const bandwidth = opts.bandwidth ?? 100e6;
  const months = opts.months ?? 36;
  const fx = current.settings.fx;
  const cur = current.settings.currency;
  // Price labour the same way in both designs so the comparison is TCO.
  const withLabour = (a: ResolvedArchitecture) => (a.settings.labourRate === rate ? a : relabour(a, rate));
  const A = withLabour(current);
  const B = withLabour(target);
  const avgA = analyze(A, { scenario: opts.scenario, load: "avg" });
  const avgB = analyze(B, { scenario: opts.scenario, load: "avg" });
  const labourOf = (a: ResolvedArchitecture) => a.components.reduce((s, c) => s + num(c.params, "opsHours", 0) * rate * a.settings.fx, 0);

  // Classify target components into phases; map each to the current component it replaces (same id).
  const phases = new Map<PhaseKind, MigrationPhase>();
  const ph = (k: PhaseKind) => {
    if (!phases.has(k)) phases.set(k, { kind: k, ...STRATEGY[k], components: [], retires: [], effortHours: 0, dataBytes: 0, transferSeconds: 0, startWeek: 0, weeks: 0, retiresMonthly: 0, startsMonthly: 0, risks: [] });
    return phases.get(k)!;
  };
  let dataTotal = 0;
  for (const t of B.components) {
    if (t.type.kind === "source") continue;
    const old = A.byId.get(t.id);
    const same = old && old.typeRef === t.typeRef && old.host === t.host && JSON.stringify(old.params) === JSON.stringify(t.params);
    if (same) continue;
    const k = phaseOf(t);
    const p = ph(k);
    p.components.push(t.id);
    p.startsMonthly += avgB.costByComponent[t.id] ?? 0;
    // Effort: hosting/ops setup is a few hours each; data path components scale with what they hold.
    let effort = k === "foundation" ? (t.type.model.host ? 6 : 3) : EFFORT[k];
    if (old) {
      const bytes = storedBytes(old, avgA.rates.inBytes.get(old.id) ?? 0);
      if (bytes > 0) {
        p.dataBytes += bytes;
        dataTotal += bytes;
        effort += Math.min(80, 8 * Math.log10(1 + bytes / 1e9));
      }
      if (old.typeId !== t.typeId) effort *= 1.5;
      p.retires.push(old.id);
      p.retiresMonthly += avgA.costByComponent[old.id] ?? 0;
    }
    p.effortHours += effort;
  }
  // Current components that disappear (no counterpart in the target) retire in the last data-path phase.
  for (const c of A.components) {
    if (c.type.kind === "source" || B.byId.has(c.id)) continue;
    const k = phaseOf(c) === "foundation" ? "decommission" : phaseOf(c);
    const p = ph(k);
    p.retires.push(c.id);
    p.retiresMonthly += avgA.costByComponent[c.id] ?? 0;
    p.effortHours += 2;
  }
  if (phases.size) {
    const dec = ph("decommission");
    dec.effortHours += 4 + 0.5 * A.components.length;
  }
  const order: PhaseKind[] = ["foundation", "edge", "compute", "streaming", "data", "analytics", "decommission"];
  const list = order.filter((k) => phases.has(k)).map((k) => phases.get(k)!);
  let week = 0;
  for (const p of list) {
    p.transferSeconds = p.dataBytes / bandwidth;
    const work = p.effortHours / (engineers * hpw);
    p.weeks = Math.max(1, Math.ceil(work + p.transferSeconds / (7 * 86400) + (p.kind === "data" || p.kind === "analytics" ? 1 : 0)));
    p.startWeek = week;
    week += p.weeks;
  }
  const durationWeeks = week;

  // Cost timeline (weekly, aggregated to months): the new side starts when its phase starts; the old side stops
  // dualRunWeeks after its phase ends.
  const weeksTotal = months * (52 / 12);
  const monthlyA = avgA.monthlyCost;
  const monthlyB = avgB.monthlyCost;
  const unPhasedB = monthlyB - list.reduce((s, p) => s + p.startsMonthly, 0);
  const unPhasedA = monthlyA - list.reduce((s, p) => s + p.retiresMonthly, 0);
  const weekly = (m: number) => m * (12 / 52);
  const oneOffLabour = list.reduce((s, p) => s + p.effortHours, 0) * rate * fx;
  const egressPerGb = priceOf("aws.transfer.internet.gb", current.settings.prices);
  const cloudData = A.components.filter((c) => B.byId.get(c.id)?.typeRef !== c.typeRef && (c.preset?.cloud === "aws" || c.preset?.cloud === "gcp" || c.preset?.cloud === "azure")).reduce((s, c) => s + storedBytes(c, avgA.rates.inBytes.get(c.id) ?? 0), 0);
  const egress = (cloudData / 1e9) * egressPerGb * fx;
  const timeline: MigrationPlan["timeline"] = [];
  let cumA = 0;
  let cumB = 0;
  let dual = 0;
  const monthOf = (w: number) => Math.floor(w / (52 / 12));
  const perMonth = new Map<number, { stay: number; migrate: number }>();
  for (let w = 0; w < weeksTotal; w++) {
    // Components both designs share keep running; each phase's new side starts with the phase, its old side stops
    // after the rollback window.
    let mig = weekly(unPhasedB);
    for (const p of list) {
      if (w >= p.startWeek) mig += weekly(p.startsMonthly);
      if (w < p.startWeek + p.weeks + dualWeeks) mig += weekly(p.retiresMonthly);
    }
    const stay = weekly(monthlyA);
    if (w < durationWeeks + dualWeeks) dual += Math.max(0, mig - Math.max(stay, weekly(monthlyB)));
    const m = monthOf(w);
    const e = perMonth.get(m) ?? { stay: 0, migrate: 0 };
    e.stay += stay;
    e.migrate += mig;
    perMonth.set(m, e);
  }
  void unPhasedA;
  // One-off labour is spread over the migration; egress lands in the data phase.
  const dataPhase = list.find((p) => p.kind === "data" || p.kind === "analytics" || p.kind === "streaming");
  for (const p of list) {
    const share = (p.effortHours * rate * fx) / Math.max(1, p.weeks);
    for (let w = p.startWeek; w < p.startWeek + p.weeks; w++) {
      const e = perMonth.get(monthOf(w));
      if (e) e.migrate += share;
    }
  }
  if (dataPhase) {
    const e = perMonth.get(monthOf(dataPhase.startWeek));
    if (e) e.migrate += egress;
  }
  let breakEven: number | undefined;
  for (let m = 0; m < months; m++) {
    const e = perMonth.get(m) ?? { stay: 0, migrate: 0 };
    cumA += e.stay;
    cumB += e.migrate;
    timeline.push({ month: m + 1, stay: e.stay, migrate: e.migrate, cumulativeStay: cumA, cumulativeMigrate: cumB });
    if (breakEven === undefined && m > 0 && cumB <= cumA && monthlyB < monthlyA) breakEven = m + 1;
  }
  const at = (m: number) => {
    const t = timeline[Math.min(timeline.length, m) - 1];
    return t ? t.cumulativeStay - t.cumulativeMigrate : 0;
  };

  // What the target changes
  const peakA = analyze(A, { scenario: opts.scenario, load: "peak" });
  const peakB = analyze(B, { scenario: opts.scenario, load: "peak" });
  const slos = peakA.slos.filter((s) => s.type !== "cost").map((s) => ({ name: s.name, before: s.pass, after: peakB.slos.find((x) => x.name === s.name)?.pass ?? false }));
  const rv = review(B, { scenario: opts.scenario });
  const critical = rv.findings.filter((f) => f.severity === "critical" || f.severity === "high").map((f) => f.title);
  const gA = guarantees(A, { scenario: opts.scenario });
  const gB = guarantees(B, { scenario: opts.scenario });
  const guaranteeChanges: string[] = [];
  for (const d of gB.destinations) {
    const o = gA.destinations.find((x) => x.id === d.id);
    if (o && o.guarantee !== d.guarantee) guaranteeChanges.push(`${d.label}: ${GUARANTEE_LABELS[o.guarantee]} → ${GUARANTEE_LABELS[d.guarantee]}`);
  }
  for (const p of list) {
    if (p.kind === "data" && p.dataBytes > 0) p.risks.push(`Write freeze at cut-over: replication lag plus DNS TTL (plan minutes, rehearse it). ${formatBytes(p.dataBytes)} to copy (${formatDuration(p.transferSeconds)} at ${formatBytes(bandwidth)}/s).`);
    if (p.kind === "streaming") p.risks.push("Consumer offsets must be translated when topics are mirrored, or consumers re-read (duplicates) or skip (loss).");
    if (p.kind === "analytics") p.risks.push("SQL dialect differences (warehouse → new engine) break models: budget for rewriting and reconciling outputs.");
    if (p.kind === "foundation") p.risks.push("Self-hosting moves on-call to you: alerts, upgrades, disk and certificate expiry need owners before cut-over.");
  }
  const sloLost = slos.filter((s) => s.before && !s.after).map((s) => s.name);
  if (sloLost.length) list.find((p) => p.kind !== "foundation")?.risks.push(`The target fails SLOs that pass today: ${sloLost.join(", ")}.`);

  const savings = monthlyA - monthlyB;
  if (!list.length) {
    return {
      currency: cur,
      current: { name: current.name, monthly: monthlyA, labour: labourOf(A) },
      target: { name: target.name, monthly: monthlyB, labour: labourOf(B) },
      monthlySavings: 0,
      oneOff: { labour: 0, egress: 0, egressWaivable: false, total: 0 },
      dualRunCost: 0,
      durationWeeks: 0,
      phases: [],
      timeline,
      savings: { months12: 0, months24: 0, months36: 0 },
      dataBytes: 0,
      checks: { slosBefore: slos.filter((s) => s.before).length, slosAfter: slos.filter((s) => s.after).length, slos, criticalFindings: critical, guaranteeChanges },
      assumptions: [],
      summary: `${target.name} runs the same components as ${current.name}: nothing to migrate.`,
    };
  }
  const parts = [
    `${current.name} ${formatMoney(monthlyA, cur)}/month → ${target.name} ${formatMoney(monthlyB, cur)}/month (TCO at ${formatMoney(rate, "USD")}/h ops labour): ${savings >= 0 ? `saves ${formatMoney(savings, cur)}/month (${formatPct(savings / Math.max(1e-9, monthlyA))})` : `costs ${formatMoney(-savings, cur)}/month more`}.`,
    `${list.length} phases over ~${durationWeeks} weeks with ${engineers} engineer(s); one-off ${formatMoney(oneOffLabour + egress, cur)} (${formatNumber(list.reduce((s, p) => s + p.effortHours, 0))} h${egress > 0 ? ` + ${formatMoney(egress, cur)} egress list price` : ""}).`,
    breakEven ? `Breaks even in month ${breakEven}; ${formatMoney(at(36), cur)} saved over 3 years.` : savings > 0 ? `Does not break even within ${months} months.` : "Never breaks even: the target costs more to run.",
    sloLost.length ? `Target fails ${sloLost.join(", ")}.` : "",
  ].filter(Boolean);
  return {
    currency: cur,
    current: { name: current.name, monthly: monthlyA, labour: labourOf(A) },
    target: { name: target.name, monthly: monthlyB, labour: labourOf(B) },
    monthlySavings: savings,
    oneOff: { labour: oneOffLabour, egress, egressWaivable: egress > 0, total: oneOffLabour + egress },
    dualRunCost: dual,
    durationWeeks,
    breakEvenMonth: breakEven,
    phases: list,
    timeline,
    savings: { months12: at(12), months24: at(24), months36: at(36) },
    dataBytes: dataTotal,
    checks: { slosBefore: slos.filter((s) => s.before).length, slosAfter: slos.filter((s) => s.after).length, slos, criticalFindings: critical, guaranteeChanges },
    assumptions: [
      `${engineers} engineer(s) × ${hpw} productive h/week; effort per component from its kind, the data it holds and whether its product changes.`,
      `Old components keep running ${dualWeeks} week(s) after their cut-over for rollback.`,
      `Data copies at ${formatBytes(bandwidth)}/s.`,
      egress > 0 ? "Egress at list price; AWS, Google Cloud and Azure waive data-transfer-out fees for customers leaving on request." : "",
      "Both designs price ops work at the same hourly rate.",
    ].filter(Boolean),
    summary: parts.join(" "),
  };
}

function relabour(a: ResolvedArchitecture, rate: number): ResolvedArchitecture {
  const spec = cloneSpec(a.spec);
  spec.settings = { ...(spec.settings ?? {}), labourRate: rate };
  const r = resolveArchitecture(spec);
  return r.arch ?? a;
}
