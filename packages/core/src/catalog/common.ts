import { HOURS_PER_MONTH, priceOf, type PriceOverrides } from "./prices";
import type { CapacityInfo, ComponentType, FailureMode, ParamDef, Params } from "./types";

export function num(p: Params, key: string, fallback = 0): number {
  const v = p[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function str(p: Params, key: string, fallback = ""): string {
  const v = p[key];
  return typeof v === "string" ? v : fallback;
}

export function bool(p: Params, key: string, fallback = false): boolean {
  const v = p[key];
  return typeof v === "boolean" ? v : fallback;
}

/** Universal Scalability Law: relative capacity of n instances (n=1 → 1). */
export function usl(n: number, sigma: number, kappa: number): number {
  if (n <= 0) return 0;
  return n / (1 + sigma * (n - 1) + kappa * n * (n - 1));
}

/** Caps capacity by the hottest key/partition: one instance must absorb hotShare of all traffic. */
export function applyHot(info: CapacityInfo, perUnit: number, hotShare: number | undefined): CapacityInfo {
  if (!hotShare || hotShare <= 0) return info;
  const hotCap = perUnit / hotShare;
  if (hotCap < info.recordsPerSec) return { ...info, recordsPerSec: hotCap, limitedBy: `hot key/partition (${(hotShare * 100).toFixed(1)}% of traffic on one instance)` };
  return info;
}

/** Containers priced like Fargate: vCPU-hour + GB-hour. */
export function containerHourly(vcpu: number, memGb: number, vcpuHour = 0.04048, gbHour = 0.004445): number {
  return vcpu * vcpuHour + memGb * gbHour;
}

// ------------------------------------------------------------------ shared parameter definitions

export const costFactorParam: ParamDef = {
  key: "costFactor",
  label: "Cost calibration factor",
  kind: "number",
  default: 1,
  min: 0,
  description:
    "Multiplier applied to every cost of this component. Set it from your real bill (preflight calibrate cost) so projections match reality.",
  advanced: true,
};

export function serverParams(opts: { buffer?: string; errorRate?: number; mtbf?: string; restart?: string } = {}): ParamDef[] {
  return [
    {
      key: "buffer",
      label: "Input buffer",
      kind: "duration",
      default: opts.buffer ?? "30s",
      description:
        "How much input can queue in front of the component, expressed as seconds of its capacity. When full, it pushes back on upstream (or drops, see onFull).",
      advanced: true,
    },
    {
      key: "onFull",
      label: "When buffer is full",
      kind: "enum",
      default: "backpressure",
      options: ["backpressure", "drop"],
      description: "backpressure: slow down upstream (no loss while upstream can buffer). drop: discard overflow (data loss).",
      advanced: true,
    },
    {
      key: "errorRate",
      label: "Record error rate",
      kind: "ratio",
      default: opts.errorRate ?? 0,
      description: "Share of records that fail processing (bad payloads, validation). Routed to the 'errors' port if connected, otherwise lost.",
    },
    {
      key: "selectivity",
      label: "Output / input records",
      kind: "ratio",
      default: 1,
      description: "Records emitted per record received (filters < 1, explodes > 1, aggregations << 1).",
    },
    {
      key: "sizeFactor",
      label: "Output / input bytes per record",
      kind: "ratio",
      default: 1,
      description: "Record size change (enrichment > 1, projection or compression < 1).",
      advanced: true,
    },
    {
      key: "mtbf",
      label: "Mean time between failures",
      kind: "duration",
      default: opts.mtbf ?? "0s",
      description: "Random crash rate used in Monte Carlo runs (0 = never crashes on its own). Incidents in scenarios are separate.",
      advanced: true,
    },
    {
      key: "restartTime",
      label: "Restart time",
      kind: "duration",
      default: opts.restart ?? "60s",
      description: "Downtime after a crash before the component serves again.",
      advanced: true,
    },
    costFactorParam,
  ];
}

export function batchParams(opts: { schedule?: string; retries?: number; failureRate?: number; selectivity?: number; sizeFactor?: number } = {}): ParamDef[] {
  return [
    {
      key: "schedule",
      label: "Schedule",
      kind: "string",
      default: opts.schedule ?? "",
      description:
        'When the job runs: cron ("0 2 * * *"), "@hourly", "@daily", "every 15m", or empty to run as soon as all upstream batch jobs finish.',
    },
    {
      key: "orchestrator",
      label: "Orchestrator",
      kind: "ref",
      default: "",
      refFamily: ["orchestrator"],
      description: "Orchestrator whose worker slots and scheduling latency this job uses (optional).",
    },
    {
      key: "retries",
      label: "Retries",
      kind: "integer",
      default: opts.retries ?? 2,
      min: 0,
      max: 10,
      description: "Attempts after a failed run before the run is declared failed.",
    },
    {
      key: "retryDelay",
      label: "Retry delay",
      kind: "duration",
      default: "5m",
      description: "Wait between attempts.",
      advanced: true,
    },
    {
      key: "failureRate",
      label: "Failure probability per run",
      kind: "ratio",
      default: opts.failureRate ?? 0.02,
      description: "Chance that an attempt fails (flaky upstreams, spot interruptions, bad data).",
    },
    {
      key: "selectivity",
      label: "Output / input records",
      kind: "ratio",
      default: opts.selectivity ?? 1,
      description: "Rows written per row read (aggregations << 1).",
    },
    {
      key: "sizeFactor",
      label: "Output / input bytes per record",
      kind: "ratio",
      default: opts.sizeFactor ?? 1,
      description: "Row size change (columnar compression, projection).",
      advanced: true,
    },
    costFactorParam,
  ];
}

export function sourceTrafficParams(defaults: { profile: string; peakToAvg?: number; peakHour?: number; burstiness?: number }): ParamDef[] {
  return [
    {
      key: "profile",
      label: "Traffic profile",
      kind: "enum",
      default: defaults.profile,
      options: ["constant", "diurnal", "business_hours", "weekly"],
      description: "Shape of traffic over time. Scenarios can override it.",
    },
    {
      key: "peakToAvg",
      label: "Peak / average",
      kind: "number",
      default: defaults.peakToAvg ?? 1.8,
      min: 1,
      max: 10,
      description: "Daily peak relative to the daily average.",
    },
    {
      key: "peakHour",
      label: "Peak hour",
      kind: "number",
      default: defaults.peakHour ?? 20,
      min: 0,
      max: 23,
      description: "Hour of day (0-23) when traffic peaks.",
      advanced: true,
    },
    {
      key: "burstiness",
      label: "Burstiness",
      kind: "ratio",
      default: defaults.burstiness ?? 0.15,
      description: "Short-term volatility of the rate (log-normal noise, ~1 minute correlation). 0 = perfectly smooth.",
      advanced: true,
    },
  ];
}

export function keyParams(keys: string, skew: number): ParamDef[] {
  return [
    {
      key: "keys",
      label: "Distinct keys",
      kind: "number",
      default: keys,
      description: "Cardinality of the partitioning key (user id, device id, account id).",
      advanced: true,
    },
    {
      key: "keySkew",
      label: "Key skew (Zipf exponent)",
      kind: "number",
      default: skew,
      min: 0,
      max: 3,
      description: "0 = uniform keys. ~1 = a few keys are very hot (power users, big tenants). Drives hot partitions.",
      advanced: true,
    },
  ];
}

export function fm(id: string, title: string, symptom: string, mitigation: string): FailureMode {
  return { id, title, symptom, mitigation };
}

// ------------------------------------------------------------------ universal pricing params

export const platformFeeParam: ParamDef = {
  key: "platformFee",
  label: "Platform / licence fee",
  kind: "number",
  default: 0,
  min: 0,
  description: "Fixed USD per month on top of usage (subscription, support plan, licence, control plane). Product presets fill it where the vendor charges one.",
  advanced: true,
};

export const pricePerGbParam: ParamDef = {
  key: "pricePerGb",
  label: "Usage price per GB",
  kind: "number",
  default: 0,
  min: 0,
  description: "Extra USD per GB received, for managed services that bill data volume (ingress, inspection, indexing). Product presets fill it where the vendor bills by GB.",
  advanced: true,
};

export const hostParam: ParamDef = {
  key: "host",
  label: "Runs on server",
  kind: "ref",
  default: "",
  refFamily: ["hosting"],
  description:
    "Server (hosting.server) this component runs on. It then shares that server's CPU, memory, disk and network, and its own infrastructure price is replaced by the server's monthly price.",
};

export const writesParam: ParamDef = {
  key: "writes",
  label: "Duplicate handling",
  kind: "enum",
  default: "auto",
  options: ["auto", "idempotent", "append", "side_effect"],
  description:
    "What this component does with a record it receives twice. auto: the product's default; idempotent: upsert/dedupe by key (repeats change nothing); append: stores every copy; side_effect: acts on every copy (notifications, API calls). Drives the delivery-guarantee analysis.",
  advanced: true,
};

export const opsHoursParam: ParamDef = {
  key: "opsHours",
  label: "Ops work (hours/month)",
  kind: "number",
  default: 0,
  min: 0,
  description: "Hands-on maintenance per month. Self-hosted products default to a realistic estimate; priced at settings.labourRate in the TCO.",
  advanced: true,
};

const footprint = (key: string, label: string, what: string): ParamDef => ({
  key,
  label,
  kind: "number",
  default: 0,
  min: 0,
  description: `${what} this component needs on its server (0 = estimated from its configuration).`,
  advanced: true,
});

export const hostCpuParam = footprint("hostCpu", "Server CPU (vCPU)", "vCPU busy at full capacity");
export const hostMemoryParam = footprint("hostMemory", "Server memory (GB)", "Memory");
export const hostDiskParam = footprint("hostDisk", "Server disk (GB)", "Disk");

/** Whether the component runs on one of your servers (its compute is then billed by the server). */
export const isHosted = (p: Params) => typeof p.host === "string" && p.host !== "";

/**
 * Adds the universal params (platform fee, per-GB usage, server placement, ops labour) to a type and folds them
 * into its own cost hooks, so both the simulator and the analytic tier charge them without knowing about them.
 *
 * A component placed on a server (`host`) keeps licences and per-GB fees, but its own compute/storage/usage price
 * is zero: the server's monthly price covers it. Only self-hostable products can be placed (see selfhost.ts), so a
 * third-party API (Claude, Pinecone) never loses its usage bill this way.
 */
function withUniversalParams(t: ComponentType): ComponentType {
  const params = [...t.params];
  const has = (k: string) => params.some((p) => p.key === k);
  const isServer = !!t.model.host;
  const takesFee = t.kind !== "source" && t.kind !== "batch";
  const takesPerGb = t.kind !== "source" && t.kind !== "pool";
  const hostable = t.kind !== "source" && !isServer;
  if (takesFee && !has("platformFee")) params.push(platformFeeParam);
  if (takesPerGb && !has("pricePerGb")) params.push(pricePerGbParam);
  if (hostable && !has("host")) params.push(hostParam, hostCpuParam, hostMemoryParam, hostDiskParam);
  if (t.kind !== "source" && !has("opsHours")) params.push(opsHoursParam);
  if (t.kind !== "source" && t.kind !== "pool" && !has("writes")) params.push(writesParam);
  const fee = (p: Params, prices?: PriceOverrides) =>
    (num(p, "platformFee", 0) + num(p, "opsHours", 0) * priceOf("labour.hour", prices)) / HOURS_PER_MONTH;
  const perGb = (p: Params, bytes: number) => (bytes / 1e9) * num(p, "pricePerGb", 0);
  const infra = (p: Params, usd: number) => (isHosted(p) ? 0 : usd);
  const m = { ...t.model };
  if (t.kind === "server" || t.kind === "sink") {
    const hourly = m.hourly;
    const usage = m.usage;
    m.hourly = (p, s) => infra(p, hourly?.(p, s) ?? 0) + fee(p, s.prices);
    m.usage = (p, u) => infra(p, usage?.(p, u) ?? 0) + perGb(p, u.bytes);
  } else if (t.kind === "log" && m.log) {
    const lm = { ...m.log };
    const hourly = lm.hourly;
    const writeCost = lm.writeCost;
    const readCost = lm.readCost;
    const storagePrice = lm.storagePrice;
    lm.hourly = (p, prices) => infra(p, hourly?.(p, prices) ?? 0) + fee(p, prices);
    lm.writeCost = (p, records, bytes, prices) => infra(p, writeCost?.(p, records, bytes, prices) ?? 0) + perGb(p, bytes);
    if (readCost) lm.readCost = (p, records, bytes, prices) => infra(p, readCost(p, records, bytes, prices));
    lm.storagePrice = (p, prices) => infra(p, storagePrice(p, prices));
    m.log = lm;
  } else if (t.kind === "batch") {
    const usage = m.usage;
    m.usage = (p, u) => infra(p, usage?.(p, u) ?? 0) + perGb(p, u.bytes);
    // Batch jobs bill per run; their fixed monthly ops labour is charged hourly like a pool's.
    m.hourly = (p, s) => fee(p, s.prices);
    if (m.batch?.runCost) {
      const bm = { ...m.batch };
      const runCost = bm.runCost!;
      // Backups keep paying their offsite storage when the job itself runs on your server.
      bm.runCost = t.family === "ops" ? runCost : (p, seconds, prices) => infra(p, runCost(p, seconds, prices));
      m.batch = bm;
    }
  } else if (t.kind === "pool") {
    const poolHourly = m.poolHourly;
    m.poolHourly = (p, prices) => infra(p, poolHourly?.(p, prices) ?? 0) + fee(p, prices);
    if (m.warehouse) {
      const wm = { ...m.warehouse };
      const clusterHourly = wm.clusterHourly;
      const perTiB = wm.perTiBScanned;
      wm.clusterHourly = (p, prices) => infra(p, clusterHourly(p, prices));
      wm.perTiBScanned = (p, prices) => infra(p, perTiB(p, prices));
      m.warehouse = wm;
    }
  }
  return { ...t, params, model: m };
}

type Draft = Omit<ComponentType, "ports" | "failureModes" | "priceKeys"> &
  Partial<Pick<ComponentType, "ports" | "failureModes" | "priceKeys">>;

export function defineType(d: Draft): ComponentType {
  return withUniversalParams({
    ports: [],
    failureModes: [],
    priceKeys: [],
    ...d,
  });
}
