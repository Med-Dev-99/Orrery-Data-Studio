import type { PriceOverrides } from "./prices";

/** How the engine treats a component. */
export type BehaviorKind =
  | "source" // generates records (push, pull with rate limits, or scheduled drops)
  | "server" // FIFO input buffer + parallel servers (processors, services, functions, connectors)
  | "sink" // a server with no outputs that records deliveries (dashboards, alerts, APIs)
  | "log" // durable log/storage with an independent cursor per consumer (Kafka, Kinesis, S3, tables)
  | "batch" // scheduled/triggered job that consumes accumulated input atomically (Spark, dbt, Python)
  | "pool"; // shared resources referenced by other components (warehouses, orchestrators)

export type Family =
  | "source"
  | "ingest"
  | "stream"
  | "compute"
  | "batch"
  | "storage"
  | "warehouse"
  | "orchestrator"
  | "serving"
  | "governance"
  | "hosting" // servers you rent or own (VPS, dedicated, bare metal) and the platforms on them
  | "network" // reverse proxies, load balancers, CDNs
  | "ops"; // monitoring, security, backups and other operational tooling

export type ParamKind =
  | "number"
  | "integer"
  | "rate" // records (or requests) per second, accepts "50k/s", "3M/h"
  | "byteRate" // bytes per second, accepts "100MB/s"
  | "size" // bytes, accepts "1.2KB"
  | "duration" // seconds, accepts "250ms", "5m"
  | "ratio" // accepts 0.2 or "20%"
  | "enum"
  | "boolean"
  | "string"
  | "time" // time of day, "06:00"
  | "ref"; // reference to another component id (e.g. the warehouse a dbt model runs on)

export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;

export interface Tunable {
  min: number;
  max: number;
  /** Discrete step; omitted with scale "pow2" means powers of two. */
  step?: number;
  scale?: "linear" | "pow2";
  /** Enum knobs: ordered from cheapest/smallest to most expensive/largest. */
  options?: string[];
}

export interface ParamDef {
  key: string;
  label: string;
  kind: ParamKind;
  default?: ParamValue;
  description: string;
  options?: string[];
  min?: number;
  max?: number;
  /** For ref params: which behaviour kinds/families the referenced component must have. */
  refFamily?: Family[];
  /** Optimizer knob definition. */
  tunable?: Tunable;
  /**
   * Relative uncertainty (coefficient of variation) of the catalog default. Monte Carlo samples it when
   * the user did not set the value explicitly. This is how "we don't really know this number" becomes
   * a visible range instead of false precision.
   */
  uncertainty?: number;
  advanced?: boolean;
  /** Where the default comes from. */
  provenance?: string;
  /**
   * Derives the default from referenced components when the user did not set it (e.g. a backup's data size
   * from the database it protects). Runs after every component is resolved.
   */
  derive?: (self: Params, lookup: (id: string) => { typeId: string; params: Params; type: ComponentType; prices: PriceOverrides } | undefined) => ParamValue | undefined;
}

/** Resources a component needs on a server, at 100% of its modelled capacity. */
export interface HostResources {
  /** vCPU busy when the component runs at full modelled capacity. */
  cpu: number;
  memGb: number;
  diskGb: number;
  /** GPU memory (GB) needed, for self-hosted inference. */
  gpuGb?: number;
}

/**
 * How to run a component yourself on a server: container image, ports, data directory, resource footprint and
 * the hands-on work it needs. Base types carry a profile when the product can be self-hosted; product presets
 * override the image and footprint (Valkey vs Redis, MySQL vs PostgreSQL).
 */
export interface SelfHostProfile {
  image: string;
  /** Container ports the service listens on. */
  ports: number[];
  /** Persistent data directory inside the container (mounted as a named volume). */
  dataDir?: string;
  env?: Record<string, string>;
  command?: string[];
  /** Shell command for the container healthcheck. */
  healthcheck?: string;
  resources: (p: Params) => HostResources;
  /** Monthly hands-on maintenance when you run it yourself: upgrades, tuning, incidents (hours). */
  opsHours: number;
  /** How a consistent backup is taken. */
  backup?: "pg_dump" | "mysqldump" | "mongodump" | "redis" | "clickhouse" | "volume" | "none";
  /** Internet-facing by design (reverse proxies, VPN endpoints). */
  public?: boolean;
  /** Bytes written to disk per byte received (append-only stores; 0 = fixed size). */
  diskGrowth?: number;
  /** Runs as a one-shot container on a timer (batch jobs). */
  oneshot?: boolean;
  /** Host-level agent installed by the bootstrap instead of a container (WireGuard, fail2ban). */
  hostAgent?: boolean;
  notes?: string;
}

/** Hardware and commercial terms of a server, resolved from its plan and overrides. */
export interface HostSpec {
  plan: string;
  provider: string;
  vcpu: number;
  /** Share of a full core each vCPU delivers (shared-vCPU plans < 1). */
  cpuShare: number;
  memGb: number;
  diskGb: number;
  gpuGb: number;
  /** Included outbound traffic per month in bytes (Infinity = unmetered). */
  trafficBytes: number;
  /** NIC bandwidth in bytes/s. */
  bandwidth: number;
  /** USD per byte of outbound traffic beyond the included quota. */
  overagePerByte: number;
  systemCpu: number;
  systemMemGb: number;
  /** Private network name: servers of the same provider on the same network exchange traffic for free. */
  network: string;
  /** Availability of one server (for estimates). */
  sla: number;
}

export interface HostModel {
  spec(p: Params, prices?: PriceOverrides): HostSpec;
}

export interface FailureMode {
  id: string;
  title: string;
  symptom: string;
  mitigation: string;
}

export interface CapacityEnv {
  /** Average bytes per record arriving at this component. */
  avgRecordSize: number;
  /** Partitions/shards of the upstream log feeding this component (undefined when not partitioned). */
  upstreamPartitions?: number;
  /** Share of traffic on the hottest upstream partition (1/partitions when uniform). */
  hotShare?: number;
  /** Instance count currently ready, when autoscaled (overrides the static param). */
  instances?: number;
  /** Number of consumer groups reading a log (shared read limits are split between them). */
  consumers?: number;
  /** Current arrival rate in records/s (size-or-time buffering windows depend on it). */
  arrivalRate?: number;
  prices?: PriceOverrides;
}

export interface CapacityInfo {
  /** Sustainable throughput in records per second. */
  recordsPerSec: number;
  /** Parallel servers used for micro-queueing (threads, slots, concurrent executions). */
  servers: number;
  /** Mean service time of one job on one server, in seconds. */
  serviceTime: number;
  /** Records per job (Lambda batch size, micro-batch...). Defaults to 1. */
  jobSize?: number;
  /** Squared coefficient of variation of the service time (1 = exponential). */
  cs2?: number;
  /** True when parallelism is capped by upstream partitions (Kafka consumer groups, Kinesis shards). */
  partitionBound?: boolean;
  /** Per-instance throughput (records/s), used for hot-partition limits. */
  perInstance?: number;
  /** Instances counted in recordsPerSec. */
  instances?: number;
  /** Human-readable explanation of what limits capacity. */
  limitedBy?: string;
}

export interface LatencyInfo {
  /** Mean processing latency added per record (seconds), excluding queueing. */
  mean: number;
  /** Coefficient of variation of that latency. */
  cv: number;
  /** Batching window (micro-batch trigger, buffering interval): adds a uniform wait in [0, window]. */
  batchWindow?: number;
}

export interface CostState {
  instances: number;
  prices?: PriceOverrides;
}

export interface Usage {
  records: number;
  bytes: number;
  /** Seconds of the tick. */
  dt: number;
  /** Executed jobs (e.g. Lambda invocations). */
  jobs: number;
  /** Average concurrency used during the tick. */
  busyServers: number;
  prices?: PriceOverrides;
}

export interface AutoscaleConfig {
  min: number;
  max: number;
  target: number; // target utilisation 0..1
  /** Seconds between scaling evaluations. */
  interval: number;
  /** Seconds a new instance needs before serving (pod start, JVM warm-up, restore). */
  readyDelay: number;
  /** Seconds to wait before scaling down (stabilisation window). */
  scaleDownDelay: number;
  /** Max instances added per evaluation (absolute). */
  maxStepUp: number;
  /** Seconds of zero throughput on every rescale (stateful jobs that restart from a savepoint). */
  rescalePause: number;
  /** Extra latency for requests served by brand new instances (cold starts). */
  coldStart: number;
}

export interface LogModel {
  /** Ingest (produce) capacity. */
  ingest(p: Params, env: CapacityEnv): { recordsPerSec: number; limitedBy: string };
  /** Read capacity offered to each consumer group. */
  readPerConsumer(p: Params, env: CapacityEnv): number;
  partitions(p: Params): number | undefined;
  retention(p: Params): number;
  replication(p: Params): number;
  produceLatency(p: Params): LatencyInfo;
  /** USD per GB-month of stored bytes (after replication). */
  storagePrice(p: Params, prices?: PriceOverrides): number;
  /** USD for a tick's writes (requests, payload units). */
  writeCost?(p: Params, records: number, bytes: number, prices?: PriceOverrides): number;
  /** USD for a tick's reads. */
  readCost?(p: Params, records: number, bytes: number, prices?: PriceOverrides): number;
  /** Fixed USD/hour (brokers, shards). */
  hourly?(p: Params, prices?: PriceOverrides): number;
  /** Whether consumers can delete individual records (GDPR erasure). */
  erasure: "row-delete" | "rewrite" | "retention-only";
  /** Read amplification for downstream batch readers given the write byte rate (small files). */
  readAmplification?(p: Params, writeBytesPerSec: number): number;
  /** Bytes already stored at t=0 (existing tables/buckets), for storage cost. */
  initialBytes?(p: Params): number;
}

export interface OrchestratorModel {
  slots(p: Params): number;
  /** Delay between a task becoming runnable and actually starting. */
  startLatency(p: Params): number;
}

export interface QueryLoadModel {
  /** Average queries per second the component sends to its warehouse while active. */
  queriesPerSec(p: Params): number;
  /** Bytes scanned per query that reaches the warehouse (after cache hits). */
  scanBytes(p: Params): number;
  /** Activity profile of the queries. */
  profile(p: Params): string;
  /** Param holding the warehouse reference. */
  poolParam: string;
}

export interface BatchEnv {
  /** Bytes/second the job achieves on its resources (warehouse cluster or own executors). */
  resourceThroughput?: number;
  /** Bytes/second the warehouse achieved at the size a duration was observed on (dbt run_results). */
  refThroughput?: number;
  prices?: PriceOverrides;
  /** Read amplification from small files in upstream tables (1 = healthy). */
  readAmplification: number;
}

export interface BatchModel {
  /**
   * Work for one run: seconds of processing at full resources (excluding fixed overhead), plus the
   * bytes scanned (for on-demand billing) and fixed overhead seconds (cluster start, scheduling).
   */
  work(p: Params, input: { records: number; bytes: number }, env: BatchEnv): {
    seconds: number;
    overhead: number;
    scannedBytes: number;
  };
  /** Which param references the warehouse pool this job runs on (if any). */
  poolParam?: string;
  /** USD for one run on the job's own compute (not used when it runs on a warehouse pool). */
  runCost?(p: Params, seconds: number, prices?: PriceOverrides): number;
  /** Deterministic failure (e.g. out of memory) for a given input. */
  deterministicFailure?(p: Params, input: { records: number; bytes: number }): string | undefined;
}

export interface WarehouseModel {
  /** Bytes/second scanned by one compute unit (cluster, slot block) at the configured size. */
  clusterThroughput(p: Params): number;
  /** Same, for another size (used to rescale durations observed on a different size). */
  throughputAtSize(p: Params, size: string): number;
  /** USD per unit-hour while running. */
  clusterHourly(p: Params, prices?: PriceOverrides): number;
  /** USD per TiB scanned (on-demand engines); 0 for provisioned engines. */
  perTiBScanned(p: Params, prices?: PriceOverrides): number;
  minUnits(p: Params): number;
  maxUnits(p: Params): number;
  /** Units billed 24/7 whatever the load (e.g. BigQuery baseline slots). */
  alwaysOnUnits(p: Params): number;
  /** Idle seconds before the warehouse suspends (Infinity = never suspends). */
  autoSuspend(p: Params): number;
  /** Queries/jobs one unit runs concurrently before queueing. */
  maxConcurrencyPerUnit(p: Params): number;
  /** Minimum billed seconds per resume. */
  minBillSeconds: number;
}

export interface SourceModel {
  /** Base records per second before traffic profiles. */
  rate(p: Params): number;
  recordSize(p: Params): number;
  /** push: producer pushes continuously; pull: extracted at sync intervals under a rate limit; drop: files at a schedule. */
  mode(p: Params): "push" | "pull" | "drop";
  /** Producers open connections to the pipeline from outside (SDKs, devices); absent when a connector reads the source. */
  inbound?: boolean;
  /** Max extraction rate (records/s) for pull sources. */
  extraction?(p: Params): number;
  syncInterval?(p: Params): number;
  /** For drop sources: period and time of day. */
  drop?(p: Params): { every: number; at: number; records: number };
  /** Seconds of production the producer can buffer before dropping data. */
  bufferSeconds(p: Params): number;
}

export interface ComponentModel {
  capacity?(p: Params, env: CapacityEnv): CapacityInfo;
  latency?(p: Params, env: CapacityEnv): LatencyInfo;
  /** Provisioned USD/hour for the current instance count. */
  hourly?(p: Params, s: CostState): number;
  /** Usage-based USD for one tick. */
  usage?(p: Params, u: Usage): number;
  autoscale?(p: Params): AutoscaleConfig | undefined;
  /** Instance count from params (replicas, parallelism, tasks...). */
  instances?(p: Params): number;
  log?: LogModel;
  batch?: BatchModel;
  warehouse?: WarehouseModel;
  orchestrator?: OrchestratorModel;
  queries?: QueryLoadModel;
  source?: SourceModel;
  /** Fixed USD/hour for pools (orchestrator environments, licences). */
  poolHourly?(p: Params, prices?: PriceOverrides): number;
  /** Servers other components run on (VPS, dedicated, bare metal). */
  host?: HostModel;
  /** Bytes sent back to clients for `records` requests (responses leave the server as egress). */
  responseBytes?(p: Params, records: number): number;
}

export interface ComponentType {
  type: string;
  family: Family;
  kind: BehaviorKind;
  title: string;
  description: string;
  /** Examples of real products this model covers. */
  examples: string[];
  icon: string;
  params: ParamDef[];
  /** Extra output ports besides "out" (e.g. "errors" for dead-letter routing). */
  ports: string[];
  /** Consumes partitions from an upstream log (parallelism capped by partitions). */
  partitionedConsumer?: boolean;
  /** Routes records by key to instances (hot keys concentrate load on one instance). */
  keyed?: boolean;
  /** Holds state or data such that a single instance is a single point of failure. */
  stateful?: boolean;
  /** Runs outside your infrastructure (relevant for GDPR processor checks). */
  external?: boolean;
  /** Changes data classification (masking downgrades PII to pseudonymised). */
  masksPii?: boolean;
  failureModes: FailureMode[];
  /** Price keys this component uses (shown with provenance in the UI). */
  priceKeys: string[];
  model: ComponentModel;
  /** How to run it yourself on a server (absent: managed-only product, cannot be placed on a host). */
  selfHost?: SelfHostProfile;
}
