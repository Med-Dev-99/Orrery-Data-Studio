import { priceOf } from "../prices";
import { containerHourly, costFactorParam, defineType, fm, num, str } from "../common";
import type { ComponentType } from "../types";

const SF_SIZES = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL"];
const SF_CREDITS = [1, 2, 4, 8, 16, 32, 64, 128];
const DBX_SIZES = ["2XS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL"];
const DBX_DBU = [4, 6, 12, 24, 40, 80, 144, 272, 528];

function unitPriceOverride() {
  return {
    key: "unitPrice",
    label: "Unit price override",
    kind: "number" as const,
    default: 0,
    min: 0,
    description: "USD per TiB scanned (per_tib) or per unit-hour (otherwise). 0 = price book (shown with provenance).",
    advanced: true,
  };
}

function sizeIndex(sizes: string[], size: string): number {
  const i = sizes.indexOf(size.toUpperCase());
  return i < 0 ? 0 : i;
}

export const warehouseTypes: ComponentType[] = [
  defineType({
    type: "warehouse.snowflake",
    family: "warehouse",
    kind: "pool",
    title: "Snowflake warehouse",
    description:
      "Virtual warehouse billed per second while running (60 s minimum per resume). Credits double with each size; queries beyond max concurrency queue unless multi-cluster scales out.",
    examples: ["Snowflake"],
    icon: "warehouse",
    params: [
      { key: "size", label: "Size", kind: "enum", default: "M", options: SF_SIZES, description: "Credits/hour: XS 1, S 2, M 4, L 8, XL 16...", tunable: { min: 0, max: 7, options: SF_SIZES } },
      { key: "minClusters", label: "Min clusters", kind: "integer", default: 1, min: 1, max: 10, description: "Multi-cluster minimum." },
      { key: "maxClusters", label: "Max clusters", kind: "integer", default: 1, min: 1, max: 10, description: "Multi-cluster maximum (Enterprise edition).", tunable: { min: 1, max: 10, step: 1 } },
      {
        key: "autoSuspend",
        label: "Auto-suspend",
        kind: "duration",
        default: "10m",
        description: "Idle time before suspending. Too high burns idle credits; too low loses the local cache.",
        tunable: { min: 60, max: 3600, options: ["1m", "2m", "5m", "10m", "30m", "1h"] },
      },
      { key: "maxConcurrency", label: "Max concurrency per cluster", kind: "integer", default: 8, min: 1, description: "MAX_CONCURRENCY_LEVEL: running queries per cluster before queueing." },
      {
        key: "scanThroughputXS",
        label: "Throughput of an XS",
        kind: "byteRate",
        default: "120MB/s",
        uncertainty: 0.5,
        description: "Effective bytes/s an XS processes for transformation workloads. Calibrate from query history.",
        provenance: "Engineering heuristic",
      },
      { key: "scaling", label: "Scaling efficiency", kind: "ratio", default: 0.9, description: "Speed-up per size step relative to ideal 2× (0.9 → 1.8×).", advanced: true },
      { key: "creditPrice", label: "USD per credit", kind: "number", default: 3, description: "Enterprise on-demand (AWS US) by default; use your contract price.", provenance: "Snowflake pricing guide" },
      costFactorParam,
    ],
    failureModes: [
      fm("idle-credits", "Idle credits", "Warehouse stays up between sparse queries", "Lower auto-suspend (60s), consolidate schedules"),
      fm("queueing", "Query queueing", "Dashboards slow while heavy transforms run on the same warehouse", "Separate BI and transform warehouses, multi-cluster"),
    ],
    priceKeys: ["snowflake.credit.enterprise"],
    model: {
      warehouse: {
        throughputAtSize: (p, size) => num(p, "scanThroughputXS", 120e6) * Math.pow(2 * num(p, "scaling", 0.9), sizeIndex(SF_SIZES, size)),
        clusterThroughput: (p) => num(p, "scanThroughputXS", 120e6) * Math.pow(2 * num(p, "scaling", 0.9), sizeIndex(SF_SIZES, str(p, "size", "M"))),
        clusterHourly: (p) => SF_CREDITS[sizeIndex(SF_SIZES, str(p, "size", "M"))] * num(p, "creditPrice", 3),
        perTiBScanned: () => 0,
        minUnits: (p) => Math.max(1, num(p, "minClusters", 1)),
        maxUnits: (p) => Math.max(Math.max(1, num(p, "minClusters", 1)), num(p, "maxClusters", 1)),
        alwaysOnUnits: () => 0,
        autoSuspend: (p) => Math.max(60, num(p, "autoSuspend", 600)),
        maxConcurrencyPerUnit: (p) => Math.max(1, num(p, "maxConcurrency", 8)),
        minBillSeconds: 60,
      },
    },
  }),
  defineType({
    type: "warehouse.bigquery",
    family: "warehouse",
    kind: "pool",
    title: "BigQuery",
    description: "Serverless warehouse. On-demand bills bytes scanned ($/TiB); Editions bill slot-hours (baseline always on, autoscaled slots while busy).",
    examples: ["Google BigQuery"],
    icon: "warehouse",
    params: [
      { key: "pricing", label: "Pricing", kind: "enum", default: "on_demand", options: ["on_demand", "editions"], description: "on_demand: per TiB scanned. editions: per slot-hour." },
      { key: "baselineSlots", label: "Baseline slots", kind: "integer", default: 0, min: 0, description: "Editions: slots always billed.", tunable: { min: 0, max: 2000, step: 100 } },
      { key: "maxSlots", label: "Max slots", kind: "integer", default: 200, min: 100, description: "Editions: autoscaling ceiling.", tunable: { min: 100, max: 4000, step: 100 } },
      { key: "throughputPerSlot", label: "Throughput per slot", kind: "byteRate", default: "4MB/s", uncertainty: 0.5, description: "Effective bytes/s per slot for transform workloads." },
      { key: "slotPrice", label: "USD per slot-hour", kind: "number", default: 0.06, description: "Enterprise edition pay-as-you-go (US).", provenance: "GCP public pricing" },
      costFactorParam,
    ],
    failureModes: [
      fm("scan-cost", "Scan costs", "Unpartitioned tables scanned in full on every query", "Partitioning, clustering, require partition filters"),
      fm("slot-contention", "Slot contention", "Queries wait for slots at the autoscaling ceiling", "Raise max slots or reservations per workload"),
    ],
    priceKeys: ["bigquery.ondemand.tib", "bigquery.enterprise.slot_hour"],
    model: {
      warehouse: {
        // One unit = 100 slots. On-demand projects get ~2,000 slots shared.
        throughputAtSize: (p) => 100 * num(p, "throughputPerSlot", 4e6),
        clusterThroughput: (p) => 100 * num(p, "throughputPerSlot", 4e6),
        clusterHourly: (p) => (str(p, "pricing", "on_demand") === "editions" ? 100 * num(p, "slotPrice", 0.06) : 0),
        perTiBScanned: (p, prices) => (str(p, "pricing", "on_demand") === "on_demand" ? priceOf("bigquery.ondemand.tib", prices) : 0),
        minUnits: (p) => (str(p, "pricing", "on_demand") === "editions" ? Math.max(1, Math.ceil(num(p, "baselineSlots", 0) / 100)) : 20),
        maxUnits: (p) => (str(p, "pricing", "on_demand") === "editions" ? Math.max(1, Math.ceil(num(p, "maxSlots", 200) / 100)) : 20),
        alwaysOnUnits: (p) => (str(p, "pricing", "on_demand") === "editions" ? Math.floor(num(p, "baselineSlots", 0) / 100) : 0),
        autoSuspend: (p) => (str(p, "pricing", "on_demand") === "editions" ? 60 : 0),
        maxConcurrencyPerUnit: () => 10,
        minBillSeconds: 60,
      },
    },
  }),
  defineType({
    type: "warehouse.databricks_sql",
    family: "warehouse",
    kind: "pool",
    title: "Databricks SQL warehouse",
    description: "SQL warehouse billed in DBUs per hour by size while running; auto-stops after idle time.",
    examples: ["Databricks SQL Serverless", "Databricks SQL Pro"],
    icon: "warehouse",
    params: [
      { key: "size", label: "Size", kind: "enum", default: "S", options: DBX_SIZES, description: "DBU/hour: 2XS 4, XS 6, S 12, M 24, L 40, XL 80...", tunable: { min: 0, max: 8, options: DBX_SIZES } },
      { key: "minClusters", label: "Min clusters", kind: "integer", default: 1, min: 1, description: "Scaling minimum." },
      { key: "maxClusters", label: "Max clusters", kind: "integer", default: 1, min: 1, description: "Scaling maximum.", tunable: { min: 1, max: 10, step: 1 } },
      { key: "autoStop", label: "Auto-stop", kind: "duration", default: "10m", description: "Idle time before stopping." },
      { key: "maxConcurrency", label: "Max concurrency per cluster", kind: "integer", default: 10, min: 1, description: "Queries per cluster before queueing." },
      { key: "scanThroughput2XS", label: "Throughput of a 2XS", kind: "byteRate", default: "150MB/s", uncertainty: 0.5, description: "Effective bytes/s of the smallest size." },
      { key: "dbuPrice", label: "USD per DBU", kind: "number", default: 0.7, description: "Serverless SQL list price (indicative).", provenance: "Databricks list price" },
      costFactorParam,
    ],
    failureModes: [fm("idle-dbus", "Idle DBUs", "Warehouse running between sparse queries", "Shorter auto-stop, serverless")],
    priceKeys: ["databricks.sql_serverless.dbu"],
    model: {
      warehouse: {
        throughputAtSize: (p, size) => num(p, "scanThroughput2XS", 150e6) * Math.pow(DBX_DBU[sizeIndex(DBX_SIZES, size)] / 4, 0.9),
        clusterThroughput: (p) => num(p, "scanThroughput2XS", 150e6) * Math.pow(DBX_DBU[sizeIndex(DBX_SIZES, str(p, "size", "S"))] / 4, 0.9),
        clusterHourly: (p) => DBX_DBU[sizeIndex(DBX_SIZES, str(p, "size", "S"))] * num(p, "dbuPrice", 0.7),
        perTiBScanned: () => 0,
        minUnits: (p) => Math.max(1, num(p, "minClusters", 1)),
        maxUnits: (p) => Math.max(Math.max(1, num(p, "minClusters", 1)), num(p, "maxClusters", 1)),
        alwaysOnUnits: () => 0,
        autoSuspend: (p) => Math.max(60, num(p, "autoStop", 600)),
        maxConcurrencyPerUnit: (p) => Math.max(1, num(p, "maxConcurrency", 10)),
        minBillSeconds: 60,
      },
    },
  }),
  defineType({
    type: "warehouse.query_engine",
    family: "warehouse",
    kind: "pool",
    title: "Query engine",
    description:
      "SQL engine over lake or warehouse storage. Three billing shapes: per TiB scanned (serverless engines), per unit-hour while active (serverless capacity units with auto-pause), or always-on clusters.",
    examples: ["Amazon Athena", "Amazon Redshift (Serverless & RA3)", "Trino", "Starburst", "Dremio", "MotherDuck", "Azure Synapse serverless", "Microsoft Fabric"],
    icon: "square-terminal",
    params: [
      {
        key: "pricing",
        label: "Billing",
        kind: "enum",
        default: "per_tib",
        options: ["per_tib", "per_unit_hour", "always_on"],
        description: "per_tib: billed per TiB scanned. per_unit_hour: capacity units billed per second while active (60 s minimum), paused when idle. always_on: provisioned cluster billed 24/7.",
      },
      { key: "units", label: "Base capacity units", kind: "integer", default: 8, min: 1, description: "RPUs, workers or nodes available at the base size (per_tib: the engine's shared capacity).", tunable: { min: 1, max: 512, scale: "pow2" } },
      { key: "maxUnits", label: "Max capacity units", kind: "integer", default: 0, min: 0, description: "Scaling ceiling for concurrent load (0 = same as base)." },
      { key: "throughputPerUnit", label: "Throughput per unit", kind: "byteRate", default: "60MB/s", uncertainty: 0.5, description: "Effective bytes/s one unit processes for transformation workloads." },
      { key: "concurrency", label: "Concurrent queries per unit", kind: "integer", default: 4, min: 1, description: "Queries one unit runs before queueing (per_tib engines: account concurrency / units)." },
      { key: "autoPause", label: "Auto-pause", kind: "duration", default: "5m", description: "per_unit_hour: idle time before capacity is released." },
      unitPriceOverride(),
      costFactorParam,
    ],
    failureModes: [
      fm("full-scans", "Full scans", "Queries scan whole tables when partitions or file pruning are missing", "Partition and cluster tables, compact small files, use columnar formats"),
      fm("queueing", "Query queueing", "Concurrency limits queue dashboards behind heavy jobs", "Workload isolation (separate workgroups/clusters), more capacity units"),
    ],
    priceKeys: ["aws.athena.tib", "aws.redshift_serverless.rpu_hour", "aws.ec2.r6i_2xlarge.hour"],
    model: {
      warehouse: {
        throughputAtSize: (p) => num(p, "throughputPerUnit", 60e6) * Math.max(1, num(p, "units", 8)),
        clusterThroughput: (p) => num(p, "throughputPerUnit", 60e6) * Math.max(1, num(p, "units", 8)),
        // A "unit" for the engine is one base-size cluster (units × unit price).
        clusterHourly: (p, prices) => {
          const pricing = str(p, "pricing", "per_tib");
          if (pricing === "per_tib") return 0;
          const unit = num(p, "unitPrice", 0) || priceOf(pricing === "always_on" ? "aws.ec2.r6i_2xlarge.hour" : "aws.redshift_serverless.rpu_hour", prices);
          return Math.max(1, num(p, "units", 8)) * unit;
        },
        perTiBScanned: (p, prices) => (str(p, "pricing", "per_tib") === "per_tib" ? num(p, "unitPrice", 0) || priceOf("aws.athena.tib", prices) : 0),
        minUnits: () => 1,
        maxUnits: (p) => Math.max(1, Math.ceil(Math.max(num(p, "maxUnits", 0), num(p, "units", 8)) / Math.max(1, num(p, "units", 8)))),
        alwaysOnUnits: (p) => (str(p, "pricing", "per_tib") === "always_on" ? 1 : 0),
        autoSuspend: (p) => (str(p, "pricing", "per_tib") === "per_unit_hour" ? Math.max(60, num(p, "autoPause", 300)) : 0),
        maxConcurrencyPerUnit: (p) => Math.max(1, num(p, "concurrency", 4) * Math.max(1, num(p, "units", 8))),
        minBillSeconds: 60,
      },
    },
  }),
  defineType({
    type: "orchestrator.airflow",
    family: "orchestrator",
    kind: "pool",
    title: "Airflow",
    description: "Workflow orchestrator. Tasks wait for free worker slots; the scheduler adds start latency to every task.",
    examples: ["Apache Airflow", "Amazon MWAA", "Astronomer", "Cloud Composer"],
    icon: "workflow",
    params: [
      { key: "slots", label: "Parallel task slots", kind: "integer", default: 32, min: 1, description: "Pool size / worker concurrency.", tunable: { min: 4, max: 256, step: 4 } },
      { key: "schedulerLatency", label: "Task start latency", kind: "duration", default: "15s", description: "Delay from runnable to running (scheduler loop, worker pickup)." },
      { key: "platform", label: "Platform", kind: "enum", default: "mwaa", options: ["mwaa", "self_hosted"], description: "Pricing model." },
      { key: "workers", label: "Workers", kind: "integer", default: 2, min: 1, description: "Worker nodes." },
      costFactorParam,
    ],
    failureModes: [fm("slot-starvation", "Slot starvation", "Ready tasks wait for workers and miss deadlines", "More slots/workers, pools per priority, shorter tasks")],
    priceKeys: ["aws.mwaa.small.hour", "aws.mwaa.worker.hour"],
    model: {
      orchestrator: { slots: (p) => Math.max(1, num(p, "slots", 32)), startLatency: (p) => num(p, "schedulerLatency", 15) },
      poolHourly: (p, prices) =>
        str(p, "platform", "mwaa") === "mwaa"
          ? priceOf("aws.mwaa.small.hour", prices) + Math.max(0, num(p, "workers", 2) - 1) * priceOf("aws.mwaa.worker.hour", prices)
          : (2 + Math.max(1, num(p, "workers", 2))) * containerHourly(2, 8),
    },
  }),
  defineType({
    type: "orchestrator.dagster",
    family: "orchestrator",
    kind: "pool",
    title: "Dagster",
    description: "Asset-oriented orchestrator. Runs launch in their own process/pod (launch latency) under a global concurrency limit.",
    examples: ["Dagster", "Dagster+", "Prefect (similar)", "Kestra (similar)"],
    icon: "workflow",
    params: [
      { key: "slots", label: "Run concurrency limit", kind: "integer", default: 20, min: 1, description: "Max concurrent runs/ops.", tunable: { min: 2, max: 200, step: 2 } },
      { key: "runLaunchLatency", label: "Run launch latency", kind: "duration", default: "30s", description: "Run worker startup (pod scheduling, imports)." },
      { key: "hourly", label: "Control plane USD/hour", kind: "number", default: 0.35, description: "Hosting or plan cost (indicative).", provenance: "Engineering heuristic" },
      costFactorParam,
    ],
    failureModes: [fm("launch-latency", "Launch latency", "Many short assets spend more time launching than running", "Group small assets into one run, in-process executor")],
    priceKeys: ["dagster.plus.hour"],
    model: {
      orchestrator: { slots: (p) => Math.max(1, num(p, "slots", 20)), startLatency: (p) => num(p, "runLaunchLatency", 30) },
      poolHourly: (p) => num(p, "hourly", 0.35),
    },
  }),
];
