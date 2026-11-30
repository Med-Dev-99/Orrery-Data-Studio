import { priceOf } from "../prices";
import { bool, costFactorParam, defineType, fm, num, serverParams, str } from "../common";
import type { ComponentType, ParamDef } from "../types";

const STORAGE_CLASS_KEY: Record<string, string> = {
  standard: "aws.s3.standard.gb_month",
  ia: "aws.s3.ia.gb_month",
  glacier_ir: "aws.s3.glacier_ir.gb_month",
};

function storageRetention(def = "0s"): ParamDef {
  return {
    key: "retention",
    label: "Retention / lifecycle expiry",
    kind: "duration",
    default: def,
    description: "Data older than this is expired (0 = keep forever). Unread data is lost when it expires.",
  };
}

function initialSize(def: string): ParamDef {
  return { key: "initialSize", label: "Existing data", kind: "size", default: def, description: "Data already stored (drives storage cost)." };
}

/** Small-file read amplification: opening a file costs roughly as much as reading `overhead` bytes. */
export function smallFileAmplification(avgFileBytes: number, overheadBytes = 16e6): number {
  if (!Number.isFinite(avgFileBytes) || avgFileBytes <= 0) return 1;
  return Math.min(25, (avgFileBytes + overheadBytes) / avgFileBytes);
}

const ICEBERG_COMPACTION_USD_PER_GB = 0.002;

const PG_CLASSES: Record<string, { writes: number; hourly: number; vcpu: number }> = {
  "r6g.large": { writes: 4000, hourly: 0.225, vcpu: 2 },
  "r6g.xlarge": { writes: 8000, hourly: 0.45, vcpu: 4 },
  "r6g.2xlarge": { writes: 16000, hourly: 0.9, vcpu: 8 },
  "r6g.4xlarge": { writes: 32000, hourly: 1.8, vcpu: 16 },
  "r6g.8xlarge": { writes: 60000, hourly: 3.6, vcpu: 32 },
};

export const storageTypes: ComponentType[] = [
  defineType({
    type: "storage.s3",
    family: "storage",
    kind: "log",
    title: "Object storage",
    description: "Data lake bucket. Request rates scale per prefix (3,500 writes and 5,500 reads per second per prefix); you pay per GB-month and per request.",
    examples: ["Amazon S3", "Google Cloud Storage", "Azure Data Lake Storage", "MinIO"],
    icon: "archive",
    params: [
      { key: "prefixes", label: "Write prefixes", kind: "integer", default: 4, min: 1, description: "Distinct key prefixes written in parallel (partition paths).", tunable: { min: 1, max: 256, scale: "pow2" } },
      { key: "objectSize", label: "Average object size", kind: "size", default: "64MB", description: "Average object written (writers batch records into objects)." },
      { key: "storageClass", label: "Storage class", kind: "enum", default: "standard", options: ["standard", "ia", "glacier_ir"], description: "Storage tier." },
      storageRetention("0s"),
      initialSize("1TB"),
      costFactorParam,
    ],
    failureModes: [
      fm("slowdown", "503 SlowDown", "Writes throttled when a prefix exceeds 3,500 PUT/s", "Spread writes across prefixes, write bigger objects"),
      fm("request-cost", "Request costs", "Millions of tiny objects make request charges exceed storage charges", "Batch into larger objects, compact"),
    ],
    priceKeys: ["aws.s3.standard.gb_month", "aws.s3.put.per_1k", "aws.s3.get.per_1k"],
    model: {
      log: {
        ingest: (p, env) => ({
          recordsPerSec: (Math.max(1, num(p, "prefixes", 4)) * 3500 * num(p, "objectSize", 64e6)) / Math.max(1, env.avgRecordSize),
          limitedBy: "3,500 PUT/s per prefix",
        }),
        readPerConsumer: (p, env) => (Math.max(1, num(p, "prefixes", 4)) * 5500 * num(p, "objectSize", 64e6)) / Math.max(1, env.avgRecordSize),
        partitions: () => undefined,
        retention: (p) => (num(p, "retention", 0) > 0 ? num(p, "retention") : Infinity),
        replication: () => 1,
        produceLatency: () => ({ mean: 0.05, cv: 0.5 }),
        storagePrice: (p, prices) => priceOf(STORAGE_CLASS_KEY[str(p, "storageClass", "standard")] ?? STORAGE_CLASS_KEY.standard, prices),
        writeCost: (p, _records, bytes, prices) => (bytes / Math.max(1, num(p, "objectSize", 64e6)) / 1000) * priceOf("aws.s3.put.per_1k", prices),
        readCost: (p, _records, bytes, prices) => (bytes / Math.max(1, num(p, "objectSize", 64e6)) / 1000) * priceOf("aws.s3.get.per_1k", prices),
        readAmplification: (p) => smallFileAmplification(num(p, "objectSize", 64e6)),
        initialBytes: (p) => num(p, "initialSize", 0),
        erasure: "rewrite",
      },
    },
  }),
  defineType({
    type: "storage.iceberg",
    family: "storage",
    kind: "log",
    title: "Lakehouse table",
    description:
      "Open table format on object storage. Every commit writes at least one file per writer: frequent commits create small files that slow every reader until compaction rewrites them.",
    examples: ["Apache Iceberg", "Delta Lake", "Apache Hudi"],
    icon: "table",
    params: [
      { key: "writers", label: "Parallel writers", kind: "integer", default: 4, min: 1, description: "Tasks writing files on each commit." },
      { key: "commitInterval", label: "Commit interval", kind: "duration", default: "60s", description: "Time between commits (streaming writers: checkpoint interval).", tunable: { min: 10, max: 3600, options: ["10s", "30s", "1m", "5m", "15m", "1h"] } },
      { key: "targetFileSize", label: "Target file size", kind: "size", default: "256MB", description: "File size compaction rewrites to." },
      { key: "compaction", label: "Compaction", kind: "boolean", default: false, description: "Scheduled rewrite of small files." },
      { key: "snapshotRetention", label: "Snapshot retention", kind: "duration", default: "5d", description: "Old snapshots (and deleted rows) are physically removed after this." },
      storageRetention("0s"),
      initialSize("2TB"),
      costFactorParam,
    ],
    failureModes: [
      fm("small-files", "Small files", "Query planning and scans slow down; request costs explode", "Enable compaction, commit less often, fewer writers per commit"),
      fm("commit-conflicts", "Commit conflicts", "Concurrent writers retry optimistic commits", "Single writer per partition, longer commit intervals"),
    ],
    priceKeys: ["aws.s3.standard.gb_month", "aws.s3.put.per_1k"],
    model: {
      log: {
        // Writers, not the table, bound ingest; model it as effectively unlimited (5 GB/s).
        ingest: (_p, env) => ({ recordsPerSec: 5e9 / Math.max(1, env.avgRecordSize), limitedBy: "writers (table itself not limiting)" }),
        readPerConsumer: (_p, env) => 5e9 / Math.max(1, env.avgRecordSize),
        partitions: () => undefined,
        retention: (p) => (num(p, "retention", 0) > 0 ? num(p, "retention") : Infinity),
        replication: () => 1,
        produceLatency: (p) => ({ mean: 0.2, cv: 0.5, batchWindow: num(p, "commitInterval", 60) }),
        storagePrice: (_p, prices) => priceOf("aws.s3.standard.gb_month", prices),
        // PUTs per commit are charged in hourly(); compaction rewrites every byte once.
        writeCost: (p, _records, bytes, prices) =>
          bool(p, "compaction") ? (bytes / 1e9) * (prices?.["iceberg.compaction.gb"] ?? ICEBERG_COMPACTION_USD_PER_GB) : 0,
        hourly: (p, prices) => {
          const commitsPerHour = 3600 / Math.max(1, num(p, "commitInterval", 60));
          const putsPerHour = commitsPerHour * (Math.max(1, num(p, "writers", 4)) + 3);
          return (putsPerHour / 1000) * priceOf("aws.s3.put.per_1k", prices);
        },
        readAmplification: (p, writeBytesPerSec) => {
          if (bool(p, "compaction")) return smallFileAmplification(num(p, "targetFileSize", 256e6));
          const avgFile = (writeBytesPerSec * Math.max(1, num(p, "commitInterval", 60))) / Math.max(1, num(p, "writers", 4));
          return smallFileAmplification(avgFile);
        },
        initialBytes: (p) => num(p, "initialSize", 0),
        erasure: "row-delete",
      },
    },
  }),
  defineType({
    type: "storage.warehouse_table",
    family: "storage",
    kind: "log",
    title: "Warehouse tables",
    description: "Tables stored in a cloud warehouse (raw/staging/marts). Loading is unconstrained here; compute lives in the warehouse component.",
    examples: ["Snowflake tables", "BigQuery datasets", "Redshift RMS", "Databricks Delta tables"],
    icon: "sheet",
    params: [
      { key: "platform", label: "Platform", kind: "enum", default: "snowflake", options: ["snowflake", "bigquery", "redshift", "databricks"], description: "Storage pricing." },
      storageRetention("0s"),
      initialSize("500GB"),
      costFactorParam,
    ],
    failureModes: [fm("unbounded-growth", "Unbounded growth", "Storage and full-rebuild costs grow forever", "Retention policies, incremental models, clustering")],
    priceKeys: ["snowflake.storage.tb_month", "bigquery.storage.active.gb_month"],
    model: {
      log: {
        ingest: (_p, env) => ({ recordsPerSec: 5e9 / Math.max(1, env.avgRecordSize), limitedBy: "load jobs (not the bottleneck here)" }),
        readPerConsumer: (_p, env) => 5e9 / Math.max(1, env.avgRecordSize),
        partitions: () => undefined,
        retention: (p) => (num(p, "retention", 0) > 0 ? num(p, "retention") : Infinity),
        replication: () => 1,
        produceLatency: () => ({ mean: 1, cv: 0.5 }),
        storagePrice: (p, prices) => {
          switch (str(p, "platform", "snowflake")) {
            case "bigquery":
              return priceOf("bigquery.storage.active.gb_month", prices);
            case "redshift":
              return 0.024;
            case "databricks":
              return priceOf("aws.s3.standard.gb_month", prices);
            default:
              return priceOf("snowflake.storage.tb_month", prices) / 1000;
          }
        },
        initialBytes: (p) => num(p, "initialSize", 0),
        erasure: "row-delete",
      },
    },
  }),
  defineType({
    type: "storage.postgres",
    family: "storage",
    kind: "server",
    title: "Operational database",
    description: "Relational database receiving writes (serving tables, feature tables). Write throughput depends on instance class, indexes and batching.",
    examples: ["PostgreSQL", "Amazon RDS/Aurora", "Cloud SQL", "MySQL"],
    icon: "database",
    stateful: true,
    params: [
      {
        key: "instanceClass",
        label: "Instance class",
        kind: "enum",
        default: "r6g.large",
        options: Object.keys(PG_CLASSES),
        description: "Instance size (write capacity and price).",
        tunable: { min: 0, max: 4, options: Object.keys(PG_CLASSES) },
      },
      { key: "writeEfficiency", label: "Write efficiency", kind: "ratio", default: 1, uncertainty: 0.5, description: "Multiplier on nominal writes/s (indexes, triggers, row size)." },
      { key: "writeLatency", label: "Write latency", kind: "duration", default: "4ms", description: "Per-write latency (commit, fsync)." },
      { key: "multiAz", label: "Multi-AZ standby", kind: "boolean", default: false, description: "Synchronous standby in another AZ (failover, no SPOF)." },
      { key: "readReplicas", label: "Read replicas", kind: "integer", default: 0, min: 0, max: 15, description: "Asynchronous read replicas." },
      { key: "storageGb", label: "Storage (GB)", kind: "number", default: 200, description: "Provisioned storage." },
      ...serverParams({ buffer: "5s", mtbf: "0s", restart: "2m" }),
    ],
    failureModes: [
      fm("write-saturation", "Write saturation", "Connection pool exhaustion, lock contention, replication lag", "Batch writes (COPY), partition tables, scale up"),
      fm("spof", "Single-AZ primary", "An AZ incident takes the database down", "Multi-AZ standby"),
    ],
    priceKeys: ["aws.rds.pg.r6g_large.hour", "aws.rds.storage.gb_month"],
    model: {
      instances: () => 1,
      capacity: (p) => {
        const cls = PG_CLASSES[str(p, "instanceClass", "r6g.large")] ?? PG_CLASSES["r6g.large"];
        const cap = cls.writes * num(p, "writeEfficiency", 1);
        const st = Math.max(0.0005, num(p, "writeLatency", 0.004));
        const servers = Math.max(1, Math.round(cap * st));
        return { recordsPerSec: cap, servers, serviceTime: st, limitedBy: `${str(p, "instanceClass", "r6g.large")} write capacity` };
      },
      latency: (p) => ({ mean: num(p, "writeLatency", 0.004), cv: 0.7 }),
      hourly: (p, s) => {
        const cls = PG_CLASSES[str(p, "instanceClass", "r6g.large")] ?? PG_CLASSES["r6g.large"];
        const copies = 1 + (bool(p, "multiAz") ? 1 : 0) + Math.max(0, num(p, "readReplicas", 0));
        // Classes scale from the large-class price so product presets (Aurora, Cloud SQL...) can remap one key.
        const instance = (cls.hourly / PG_CLASSES["r6g.large"].hourly) * priceOf("aws.rds.pg.r6g_large.hour", s.prices);
        return instance * copies + (num(p, "storageGb", 200) * priceOf("aws.rds.storage.gb_month", s.prices)) / 730;
      },
    },
  }),
  defineType({
    type: "storage.redis",
    family: "storage",
    kind: "server",
    title: "In-memory store",
    description: "Low-latency key-value store for online features, sessions and counters.",
    examples: ["Redis", "Valkey", "ElastiCache", "Memorystore", "DynamoDB (as KV)"],
    icon: "memory-stick",
    stateful: true,
    params: [
      { key: "nodes", label: "Shards / nodes", kind: "integer", default: 2, min: 1, description: "Primary shards.", tunable: { min: 1, max: 32, step: 1 } },
      { key: "opsPerNode", label: "Writes per node", kind: "rate", default: "80k/s", uncertainty: 0.3, description: "Sustained write operations per node." },
      { key: "replicasPerShard", label: "Replicas per shard", kind: "integer", default: 1, min: 0, max: 5, description: "Replicas for failover (0 = SPOF)." },
      { key: "nodeHourly", label: "Node hourly price", kind: "number", default: 0.206, description: "USD per node-hour (cache.r6g.large).", advanced: true },
      ...serverParams({ buffer: "2s" }),
    ],
    failureModes: [fm("memory-eviction", "Memory pressure", "Evictions or OOM when the working set outgrows memory", "TTLs, more shards, smaller values")],
    priceKeys: ["aws.elasticache.r6g_large.hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "nodes", 2)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "nodes", 2));
        const per = num(p, "opsPerNode", 80000);
        return { recordsPerSec: n * per, servers: n * 4, serviceTime: 4 / per, perInstance: per, instances: n, limitedBy: `${n} node(s)` };
      },
      latency: () => ({ mean: 0.001, cv: 0.5 }),
      hourly: (p, s) => s.instances * (1 + Math.max(0, num(p, "replicasPerShard", 1))) * num(p, "nodeHourly", 0.206),
    },
  }),
  defineType({
    type: "storage.clickhouse",
    family: "storage",
    kind: "server",
    title: "Real-time OLAP",
    description: "Columnar database for sub-second analytics on fresh data. Prefers batched inserts; async inserts add a flush window.",
    examples: ["ClickHouse", "Apache Druid", "Apache Pinot", "StarRocks"],
    icon: "chart-column",
    stateful: true,
    params: [
      { key: "nodes", label: "Nodes", kind: "integer", default: 3, min: 1, description: "Nodes (8 vCPU).", tunable: { min: 1, max: 32, step: 1 } },
      { key: "insertThroughputPerNode", label: "Insert rows/s per node", kind: "rate", default: "200k/s", uncertainty: 0.4, description: "Batched insert throughput per node." },
      { key: "insertFlush", label: "Async insert flush", kind: "duration", default: "1s", description: "Buffer time before rows become queryable." },
      { key: "nodeHourly", label: "Node hourly price", kind: "number", default: 0.6, description: "USD per node-hour.", advanced: true },
      ...serverParams({ buffer: "10s" }),
    ],
    failureModes: [fm("too-many-parts", "Too many parts", "Inserts rejected when merges fall behind tiny inserts", "Batch inserts, async_insert, fewer partitions")],
    priceKeys: ["clickhouse.node_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "nodes", 3)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "nodes", 3));
        const per = num(p, "insertThroughputPerNode", 200000);
        return { recordsPerSec: n * per, servers: n * 8, serviceTime: 8 / per, perInstance: per, instances: n, limitedBy: `${n} node(s)` };
      },
      latency: (p) => ({ mean: 0.05, cv: 0.5, batchWindow: num(p, "insertFlush", 1) }),
      hourly: (p, s) => s.instances * num(p, "nodeHourly", 0.6),
    },
  }),
];
