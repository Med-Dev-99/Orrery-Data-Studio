import { priceOf } from "../prices";
import { batchParams, containerHourly, defineType, fm, num, str, usl } from "../common";
import type { ComponentType } from "../types";

function sparkNodeHourly(platform: string, prices?: Record<string, number>): number {
  switch (platform) {
    case "glue":
      return priceOf("aws.glue.dpu_hour", prices);
    case "databricks":
      return priceOf("aws.ec2.m5_xlarge.hour", prices) + 0.69 * priceOf("databricks.jobs.dbu", prices);
    case "dataproc":
      return priceOf("gcp.dataproc.n2_standard_4.hour", prices);
    default:
      return priceOf("aws.ec2.m5_xlarge.hour", prices) + priceOf("aws.emr.uplift.m5_xlarge.hour", prices);
  }
}

export const batchTypes: ComponentType[] = [
  defineType({
    type: "batch.spark",
    family: "batch",
    kind: "batch",
    title: "Spark batch job",
    description: "Distributed batch transformation on its own cluster. Duration = startup + bytes / (USL-scaled executor throughput); small files upstream slow it down.",
    examples: ["Spark on EMR", "Databricks Jobs", "AWS Glue", "Dataproc"],
    icon: "flame",
    params: [
      { key: "platform", label: "Platform", kind: "enum", default: "emr", options: ["emr", "databricks", "glue", "dataproc"], description: "Drives pricing and startup defaults." },
      { key: "executors", label: "Executors", kind: "integer", default: 10, min: 1, description: "Worker nodes (4 vCPU each).", tunable: { min: 2, max: 200, step: 2 } },
      {
        key: "throughputPerExecutor",
        label: "Throughput per executor",
        kind: "byteRate",
        default: "80MB/s",
        uncertainty: 0.4,
        description: "Input bytes/s one executor processes for this job (scan + shuffle + write).",
        provenance: "Engineering heuristic for Parquet ETL with one shuffle",
      },
      { key: "startup", label: "Cluster startup", kind: "duration", default: "4m", description: "Provisioning + bootstrap before tasks run (serverless/pools: 30s-1m)." },
      { key: "uslSigma", label: "Contention (USL σ)", kind: "number", default: 0.05, description: "Serial fraction (driver, skewed stages).", advanced: true },
      { key: "uslKappa", label: "Coherency (USL κ)", kind: "number", default: 0.0002, description: "Shuffle coordination cost.", advanced: true },
      ...batchParams({ schedule: "", retries: 2, failureRate: 0.02, selectivity: 0.3, sizeFactor: 0.4 }),
    ],
    failureModes: [
      fm("spot-interruption", "Spot / node loss", "Stage retries, longer runtimes, occasional failures", "On-demand core nodes, graceful decommissioning"),
      fm("data-skew", "Skewed stage", "One task runs for hours while others finish", "AQE skew join, salting, repartitioning"),
      fm("small-files", "Small files", "Listing and opening thousands of tiny files dominates runtime", "Compaction, larger commit intervals, fewer writers"),
    ],
    priceKeys: ["aws.ec2.m5_xlarge.hour", "aws.emr.uplift.m5_xlarge.hour", "aws.glue.dpu_hour", "databricks.jobs.dbu"],
    model: {
      instances: (p) => Math.max(1, num(p, "executors", 10)),
      batch: {
        work: (p, input, env) => {
          const n = Math.max(1, num(p, "executors", 10));
          const rate = usl(n, num(p, "uslSigma", 0.05), num(p, "uslKappa", 0.0002)) * num(p, "throughputPerExecutor", 80e6);
          const startup = str(p, "platform", "emr") === "glue" ? Math.max(60, num(p, "startup", 60)) : num(p, "startup", 240);
          return { seconds: (input.bytes * env.readAmplification) / Math.max(1, rate), overhead: startup, scannedBytes: input.bytes };
        },
        runCost: (p, seconds, prices) => {
          const n = Math.max(1, num(p, "executors", 10)) + 1;
          const billed = str(p, "platform", "emr") === "glue" ? Math.max(60, seconds) : seconds;
          return (billed / 3600) * n * sparkNodeHourly(str(p, "platform", "emr"), prices);
        },
      },
    },
  }),
  defineType({
    type: "batch.dbt_model",
    family: "batch",
    kind: "batch",
    title: "dbt model",
    description:
      "SQL model run on a warehouse. Tables rebuild from scratch, incrementals process only new data, views/ephemerals cost nothing at build time. Concurrent models share the warehouse.",
    examples: ["dbt Core", "dbt Cloud", "SQLMesh", "Dataform"],
    icon: "blocks",
    params: [
      { key: "warehouse", label: "Warehouse", kind: "ref", default: "", refFamily: ["warehouse"], description: "Warehouse this model runs on." },
      {
        key: "materialization",
        label: "Materialization",
        kind: "enum",
        default: "table",
        options: ["table", "incremental", "view", "ephemeral"],
        description: "table: full rebuild each run. incremental: new data only. view/ephemeral: no build cost.",
      },
      { key: "tableSize", label: "Table size (full rebuild scan)", kind: "size", default: "20GB", description: "Bytes scanned by a full rebuild (table materialization)." },
      { key: "complexity", label: "Query complexity", kind: "number", default: 1, min: 0.1, description: "Work multiplier for joins/window functions (1 = simple scan + aggregate)." },
      {
        key: "baseDuration",
        label: "Observed duration",
        kind: "duration",
        default: "0s",
        description: "Measured runtime (e.g. from run_results.json). When set, it overrides the bytes-based estimate and is rescaled by warehouse size.",
      },
      { key: "observedOn", label: "Observed on size", kind: "string", default: "", description: "Warehouse size the observed duration was measured on (e.g. M).", advanced: true },
      ...batchParams({ schedule: "", retries: 1, failureRate: 0.01 }),
    ],
    failureModes: [
      fm("full-refresh-cost", "Full rebuilds", "Large tables rebuilt every run burn credits", "Incremental materialization with a unique key"),
      fm("queueing", "Warehouse queueing", "Models wait for concurrency slots on a busy warehouse", "Multi-cluster warehouses, separate transform warehouse, fewer threads"),
    ],
    model: {
      batch: {
        poolParam: "warehouse",
        work: (p, input, env) => {
          const mat = str(p, "materialization", "table");
          if (mat === "view" || mat === "ephemeral") return { seconds: 0, overhead: 0, scannedBytes: 0 };
          const scanned = mat === "table" ? Math.max(num(p, "tableSize", 20e9), input.bytes) : input.bytes;
          const base = num(p, "baseDuration", 0);
          const thr = Math.max(1, env.resourceThroughput ?? 100e6);
          if (base > 0) {
            const ratio = env.refThroughput ? env.refThroughput / thr : 1;
            return { seconds: base * ratio, overhead: 3, scannedBytes: scanned };
          }
          return { seconds: (scanned * num(p, "complexity", 1) * env.readAmplification) / thr, overhead: 3, scannedBytes: scanned };
        },
      },
    },
  }),
  defineType({
    type: "batch.python",
    family: "batch",
    kind: "batch",
    title: "Python job",
    description: "Single-node job (pandas, Polars, DuckDB) in a container. pandas needs several times its input in RAM; DuckDB spills instead of crashing.",
    examples: ["pandas", "Polars", "DuckDB", "Airflow PythonOperator", "Cloud Run jobs"],
    icon: "file-code",
    params: [
      { key: "engine", label: "Engine", kind: "enum", default: "pandas", options: ["pandas", "polars", "duckdb"], description: "Determines the memory model." },
      { key: "throughput", label: "Throughput", kind: "byteRate", default: "40MB/s", uncertainty: 0.5, description: "Input bytes per second processed." },
      { key: "cpu", label: "vCPU", kind: "number", default: 2, description: "Container vCPU." },
      { key: "memory", label: "Memory", kind: "size", default: "8GB", description: "Container memory.", tunable: { min: 2e9, max: 128e9, scale: "pow2" } },
      { key: "startup", label: "Startup", kind: "duration", default: "30s", description: "Container start + imports." },
      ...batchParams({ schedule: "", retries: 1, failureRate: 0.01 }),
    ],
    failureModes: [fm("oom", "Out of memory", "Job killed when the input outgrows RAM (pandas ~5× input)", "Polars/DuckDB, chunked processing, or a distributed engine")],
    priceKeys: ["aws.fargate.vcpu_hour", "aws.fargate.gb_hour"],
    model: {
      batch: {
        work: (p, input, env) => {
          const engine = str(p, "engine", "pandas");
          let rate = num(p, "throughput", 40e6);
          if (engine === "duckdb" && input.bytes > num(p, "memory", 8e9) * 0.8) rate *= 0.5; // spilling
          return { seconds: (input.bytes * env.readAmplification) / Math.max(1, rate), overhead: num(p, "startup", 30), scannedBytes: input.bytes };
        },
        runCost: (p, seconds, prices) =>
          (seconds / 3600) * containerHourly(num(p, "cpu", 2), num(p, "memory", 8e9) / 1e9, priceOf("aws.fargate.vcpu_hour", prices), priceOf("aws.fargate.gb_hour", prices)),
        deterministicFailure: (p, input) => {
          const engine = str(p, "engine", "pandas");
          const mem = num(p, "memory", 8e9);
          const factor = engine === "pandas" ? 5 : engine === "polars" ? 2 : 0;
          if (factor > 0 && input.bytes * factor > mem) {
            return `out of memory: ${engine} needs ~${factor}× its input (${(input.bytes / 1e9).toFixed(1)} GB) in RAM, limit is ${(mem / 1e9).toFixed(1)} GB`;
          }
          return undefined;
        },
      },
    },
  }),
];
