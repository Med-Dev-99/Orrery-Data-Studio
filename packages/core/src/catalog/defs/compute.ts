import { priceOf } from "../prices";
import { applyHot, bool, containerHourly, defineType, fm, num, serverParams, str, usl } from "../common";
import type { CapacityInfo, ComponentType, ParamDef } from "../types";

function uslParams(sigma: number, kappa: number): ParamDef[] {
  return [
    {
      key: "uslSigma",
      label: "Contention (USL σ)",
      kind: "number",
      default: sigma,
      min: 0,
      max: 1,
      description: "Universal Scalability Law contention coefficient: serial fraction that stops linear scaling. Calibrate from load tests.",
      advanced: true,
    },
    {
      key: "uslKappa",
      label: "Coherency (USL κ)",
      kind: "number",
      default: kappa,
      min: 0,
      max: 0.1,
      description: "USL coherency coefficient: cross-instance coordination cost that eventually makes adding instances slower.",
      advanced: true,
    },
  ];
}


export const computeTypes: ComponentType[] = [
  defineType({
    type: "compute.flink",
    family: "compute",
    kind: "server",
    title: "Stream processor (Flink)",
    description:
      "Stateful stream processing with keyed state and checkpoints. Throughput scales with parallelism (USL), hot keys pin load on one subtask, crashes replay from the last checkpoint.",
    examples: ["Apache Flink", "Managed Service for Apache Flink", "Confluent Flink", "Kafka Streams (similar)"],
    icon: "zap",
    stateful: true,
    keyed: true,
    ports: ["errors", "late"],
    params: [
      {
        key: "parallelism",
        label: "Parallelism",
        kind: "integer",
        default: 8,
        min: 1,
        max: 4096,
        description: "Task slots / subtasks of the bottleneck operator.",
        tunable: { min: 1, max: 256, step: 1 },
      },
      {
        key: "throughputPerSlot",
        label: "Throughput per slot",
        kind: "rate",
        default: "2.5k/s",
        uncertainty: 0.4,
        description: "Records/s one slot sustains for this job (stateless maps: 10-50k/s; windowed joins with RocksDB: 1-5k/s).",
        provenance: "Engineering heuristic; calibrate with a load test",
      },
      { key: "processingLatency", label: "Operator latency", kind: "duration", default: "80ms", description: "Per-record latency through the job (network buffers, state access)." },
      { key: "checkpointInterval", label: "Checkpoint interval", kind: "duration", default: "60s", description: "On a crash, on average half an interval of input is replayed." },
      {
        key: "outputGuarantee",
        label: "Output guarantee",
        kind: "enum",
        default: "at_least_once",
        options: ["at_least_once", "exactly_once"],
        description: "exactly_once: transactional (two-phase-commit) sinks commit with each checkpoint, so a restart re-emits nothing into Kafka, Iceberg or files. Adds up to one checkpoint interval of latency for transactional readers.",
        advanced: true,
      },
      {
        key: "platform",
        label: "Platform",
        kind: "enum",
        default: "managed",
        options: ["managed", "self_hosted"],
        description: "managed: priced per KPU (1 vCPU, 4 GB) + 1 KPU per application. self_hosted: container pricing per slot.",
      },
      { key: "autoscale", label: "Autoscaling", kind: "boolean", default: false, description: "Rescale parallelism with load (each rescale restarts from a savepoint)." },
      { key: "minParallelism", label: "Min parallelism", kind: "integer", default: 2, min: 1, description: "Autoscaling lower bound.", advanced: true },
      { key: "maxParallelism", label: "Max parallelism", kind: "integer", default: 64, min: 1, description: "Autoscaling upper bound.", advanced: true },
      ...uslParams(0.03, 0.0002),
      ...serverParams({ buffer: "5s", mtbf: "14d", restart: "90s" }),
    ],
    failureModes: [
      fm("backpressure", "Backpressure", "Checkpoints slow down, consumer lag grows upstream", "Scale parallelism, fix slow operators/sinks, check skew"),
      fm("hot-key", "Hot key skew", "One subtask at 100% while others idle", "Two-phase aggregation, key salting, local pre-aggregation"),
      fm("checkpoint-failure", "Checkpoint failures", "Restarts replay large windows of data; recovery time grows with state", "Incremental checkpoints, shorter intervals, unaligned checkpoints"),
    ],
    priceKeys: ["aws.flink.kpu_hour", "aws.fargate.vcpu_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "parallelism", 8)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "parallelism", 8));
        const per = num(p, "throughputPerSlot", 2500);
        const cap = usl(n, num(p, "uslSigma", 0.03), num(p, "uslKappa", 0.0002)) * per;
        return applyHot(
          { recordsPerSec: cap, servers: n, serviceTime: 1 / per, perInstance: per, instances: n, limitedBy: `parallelism ${n}` },
          per,
          env.hotShare,
        );
      },
      latency: (p) => ({ mean: num(p, "processingLatency", 0.08), cv: 0.6 }),
      hourly: (p, s) =>
        str(p, "platform", "managed") === "managed"
          ? (s.instances + 1) * priceOf("aws.flink.kpu_hour", s.prices)
          : s.instances * containerHourly(1, 4, priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices)),
      autoscale: (p) =>
        bool(p, "autoscale")
          ? {
              min: Math.max(1, num(p, "minParallelism", 2)),
              max: Math.max(1, num(p, "maxParallelism", 64)),
              target: 0.7,
              interval: 60,
              readyDelay: 0,
              scaleDownDelay: 900,
              maxStepUp: 64,
              rescalePause: num(p, "restartTime", 90),
              coldStart: 0,
            }
          : undefined,
    },
  }),
  defineType({
    type: "compute.spark_streaming",
    family: "compute",
    kind: "server",
    title: "Micro-batch streaming (Spark)",
    description: "Spark Structured Streaming: records wait for the next trigger; each micro-batch pays a scheduling overhead. Tasks are capped by source partitions.",
    examples: ["Spark Structured Streaming", "Databricks streaming", "EMR"],
    icon: "sparkles",
    stateful: true,
    partitionedConsumer: true,
    keyed: true,
    ports: ["errors"],
    params: [
      { key: "executors", label: "Executors", kind: "integer", default: 4, min: 1, description: "Executor count.", tunable: { min: 1, max: 100, step: 1 } },
      { key: "coresPerExecutor", label: "Cores per executor", kind: "integer", default: 4, min: 1, description: "Cores (task slots) per executor." },
      { key: "throughputPerCore", label: "Throughput per core", kind: "rate", default: "3k/s", uncertainty: 0.4, description: "Records/s per core for this query." },
      {
        key: "triggerInterval",
        label: "Trigger interval",
        kind: "duration",
        default: "10s",
        description: "Micro-batch interval: records wait up to one interval before processing starts.",
        tunable: { min: 1, max: 300, options: ["1s", "5s", "10s", "30s", "1m", "5m"] },
      },
      {
        key: "outputGuarantee",
        label: "Output guarantee",
        kind: "enum",
        default: "at_least_once",
        options: ["at_least_once", "exactly_once"],
        description: "exactly_once: idempotent/transactional sinks (Delta, Iceberg, foreachBatch with batch ids) so a re-run micro-batch writes nothing twice.",
        advanced: true,
      },
      { key: "batchOverhead", label: "Per-batch overhead", kind: "duration", default: "1.5s", description: "Planning, scheduling and commit time per micro-batch." },
      { key: "pricePerExecutorHour", label: "Price per executor-hour", kind: "number", default: 0.24, description: "USD (EMR m5.xlarge + uplift by default).", advanced: true },
      ...serverParams({ buffer: "10s", mtbf: "30d", restart: "3m" }),
    ],
    failureModes: [
      fm("batch-overrun", "Micro-batch overrun", "Batches take longer than the trigger interval, latency compounds", "More executors/partitions or longer trigger"),
      fm("partition-cap", "Partition-bound parallelism", "Extra cores idle because the topic has fewer partitions", "Increase topic partitions or set minPartitions"),
    ],
    priceKeys: ["aws.ec2.m5_xlarge.hour", "aws.emr.uplift.m5_xlarge.hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "executors", 4)) * Math.max(1, num(p, "coresPerExecutor", 4)),
      capacity: (p, env) => {
        let cores = env.instances ?? Math.max(1, num(p, "executors", 4)) * Math.max(1, num(p, "coresPerExecutor", 4));
        let limitedBy = `${cores} cores`;
        if (env.upstreamPartitions && env.upstreamPartitions < cores) {
          cores = env.upstreamPartitions;
          limitedBy = `${cores} source partitions`;
        }
        const per = num(p, "throughputPerCore", 3000);
        const trigger = Math.max(0.1, num(p, "triggerInterval", 10));
        const efficiency = Math.max(0.1, 1 - num(p, "batchOverhead", 1.5) / trigger);
        const cap = usl(cores, 0.02, 0.0001) * per * efficiency;
        return applyHot({ recordsPerSec: cap, servers: cores, serviceTime: 1 / per, perInstance: per * efficiency, instances: cores, limitedBy, partitionBound: true }, per * efficiency, env.hotShare);
      },
      latency: (p) => {
        const trigger = Math.max(0.1, num(p, "triggerInterval", 10));
        return { mean: num(p, "batchOverhead", 1.5) + 0.25 * trigger, cv: 0.4, batchWindow: trigger };
      },
      hourly: (p) => (Math.max(1, num(p, "executors", 4)) + 1) * num(p, "pricePerExecutorHour", 0.24),
    },
  }),
  defineType({
    type: "compute.k8s_service",
    family: "compute",
    kind: "server",
    title: "Service / consumer (Kubernetes)",
    description:
      "Containerised consumer or request service. Replicas × concurrency / service time; HPA adds pods after a delay; synchronous callers retry on timeouts (retry storms).",
    examples: ["Kubernetes Deployment + HPA", "ECS service", "Cloud Run", "Kafka consumer group"],
    icon: "container",
    partitionedConsumer: true,
    ports: ["errors"],
    params: [
      { key: "replicas", label: "Replicas", kind: "integer", default: 3, min: 1, description: "Pods (initial count when autoscaling).", tunable: { min: 1, max: 100, step: 1 } },
      { key: "concurrencyPerReplica", label: "Concurrency per replica", kind: "integer", default: 8, min: 1, description: "In-flight requests/records one pod handles in parallel." },
      { key: "serviceTime", label: "Service time", kind: "duration", default: "25ms", uncertainty: 0.3, description: "Time to process one request/record." },
      { key: "cpu", label: "vCPU per pod", kind: "number", default: 1, description: "Requested vCPU." },
      { key: "memory", label: "Memory per pod (GB)", kind: "number", default: 2, description: "Requested memory in GB." },
      { key: "autoscale", label: "HPA autoscaling", kind: "boolean", default: true, description: "Horizontal Pod Autoscaler on utilisation." },
      { key: "minReplicas", label: "Min replicas", kind: "integer", default: 2, min: 1, description: "HPA minimum.", tunable: { min: 1, max: 50, step: 1 } },
      { key: "maxReplicas", label: "Max replicas", kind: "integer", default: 20, min: 1, description: "HPA maximum.", tunable: { min: 1, max: 200, step: 1 } },
      { key: "targetUtilization", label: "HPA target utilisation", kind: "ratio", default: 0.7, description: "HPA scales to keep utilisation near this target." },
      { key: "podStartup", label: "Pod startup", kind: "duration", default: "45s", description: "Scheduling + image pull + readiness before a new pod serves." },
      { key: "timeout", label: "Caller timeout", kind: "duration", default: "0s", description: "Synchronous caller timeout (0 = asynchronous, no timeouts)." },
      { key: "retries", label: "Caller retries", kind: "integer", default: 0, min: 0, max: 10, description: "Retries by callers on timeout. With timeouts this can create retry storms." },
      ...uslParams(0.01, 0),
      ...serverParams({ buffer: "20s", mtbf: "0s", restart: "45s" }),
    ],
    failureModes: [
      fm("hpa-lag", "Autoscaling lag", "Latency spikes during sudden load until new pods are ready", "Lower podStartup, keep warm headroom (higher minReplicas), predictive scaling"),
      fm("retry-storm", "Retry storm / metastable failure", "Timeouts trigger retries that add load, keeping the service overloaded after the trigger is gone", "Retry budgets, exponential backoff with jitter, load shedding, circuit breakers"),
    ],
    priceKeys: ["aws.fargate.vcpu_hour", "aws.fargate.gb_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "replicas", 3)),
      capacity: (p, env) => {
        let n = env.instances ?? Math.max(1, num(p, "replicas", 3));
        let limitedBy = `${n} replicas`;
        if (env.upstreamPartitions && env.upstreamPartitions < n) {
          n = env.upstreamPartitions;
          limitedBy = `${n} partitions (extra replicas idle)`;
        }
        const conc = Math.max(1, num(p, "concurrencyPerReplica", 8));
        const st = Math.max(1e-4, num(p, "serviceTime", 0.025));
        const per = conc / st;
        const cap = usl(n, num(p, "uslSigma", 0.01), num(p, "uslKappa", 0)) * per;
        const info: CapacityInfo = { recordsPerSec: cap, servers: n * conc, serviceTime: st, perInstance: per, instances: n, limitedBy };
        return env.upstreamPartitions ? applyHot(info, per, env.hotShare) : info;
      },
      latency: (p) => ({ mean: num(p, "serviceTime", 0.025), cv: 0.8 }),
      hourly: (p, s) => s.instances * containerHourly(num(p, "cpu", 1), num(p, "memory", 2), priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices)),
      autoscale: (p) =>
        bool(p, "autoscale", true)
          ? {
              min: Math.max(1, num(p, "minReplicas", 2)),
              max: Math.max(1, num(p, "maxReplicas", 20)),
              target: Math.min(0.95, Math.max(0.2, num(p, "targetUtilization", 0.7))),
              interval: 15,
              readyDelay: num(p, "podStartup", 45),
              scaleDownDelay: 300,
              maxStepUp: 4,
              rescalePause: 0,
              coldStart: 0,
            }
          : undefined,
    },
  }),
  defineType({
    type: "compute.lambda",
    family: "compute",
    kind: "server",
    title: "Serverless function",
    description:
      "Functions invoked per batch of records. Concurrency is capped by the account/reserved limit and, for stream sources, by shards × parallelization factor. New instances pay a cold start.",
    examples: ["AWS Lambda", "Google Cloud Functions", "Azure Functions"],
    icon: "square-function",
    partitionedConsumer: true,
    ports: ["errors"],
    params: [
      { key: "duration", label: "Base duration", kind: "duration", default: "120ms", uncertainty: 0.3, description: "Invocation duration excluding per-record work." },
      { key: "perRecordTime", label: "Per-record time", kind: "duration", default: "2ms", uncertainty: 0.3, description: "Additional duration per record in the batch." },
      { key: "batchSize", label: "Batch size", kind: "integer", default: 100, min: 1, max: 10000, description: "Records per invocation (1 for API-style invocations)." },
      { key: "batchWindow", label: "Batching window", kind: "duration", default: "0s", description: "Max wait to fill a batch (MaximumBatchingWindowInSeconds)." },
      {
        key: "concurrencyLimit",
        label: "Concurrency limit",
        kind: "integer",
        default: 1000,
        min: 1,
        description: "Reserved or account-level concurrency (default regional quota is 1,000).",
        provenance: "AWS Lambda default quotas",
        tunable: { min: 10, max: 10000, step: 10 },
      },
      { key: "parallelizationFactor", label: "Parallelization factor", kind: "integer", default: 1, min: 1, max: 10, description: "Concurrent batches per shard for Kinesis/DynamoDB stream sources." },
      { key: "memory", label: "Memory", kind: "size", default: "1024MB", description: "Function memory (billing is GB-seconds)." },
      { key: "coldStart", label: "Cold start", kind: "duration", default: "400ms", description: "Init duration paid by requests landing on new instances." },
      { key: "timeout", label: "Caller timeout", kind: "duration", default: "0s", description: "Synchronous caller timeout (0 = asynchronous)." },
      { key: "retries", label: "Retries", kind: "integer", default: 0, min: 0, max: 10, description: "Retries on timeout/throttle by callers." },
      ...serverParams({ buffer: "30s", restart: "1s" }),
    ],
    failureModes: [
      fm("throttling", "Throttling", "Invocations rejected beyond the concurrency limit; stream iterator age grows", "Raise reserved concurrency, bigger batches, more shards"),
      fm("cold-starts", "Cold starts", "Latency spikes when concurrency jumps", "Provisioned concurrency, smaller packages, SnapStart"),
    ],
    priceKeys: ["aws.lambda.per_million", "aws.lambda.gb_second"],
    model: {
      instances: (p) => Math.max(1, num(p, "concurrencyLimit", 1000)),
      capacity: (p, env) => {
        const limit = Math.max(1, num(p, "concurrencyLimit", 1000));
        let conc = Math.min(limit, env.instances ?? limit);
        let limitedBy = env.instances !== undefined && env.instances < limit ? `${Math.round(conc)} warm instances (scaling up)` : `concurrency limit ${limit}`;
        const factor = Math.max(1, num(p, "parallelizationFactor", 1));
        if (env.upstreamPartitions && env.upstreamPartitions * factor < conc) {
          conc = env.upstreamPartitions * factor;
          limitedBy = `${env.upstreamPartitions} shards × parallelization ${factor}`;
        }
        const batch = Math.max(1, num(p, "batchSize", 100));
        const d = Math.max(0.001, num(p, "duration", 0.12) + num(p, "perRecordTime", 0.002) * batch);
        const perConc = batch / d;
        const info: CapacityInfo = { recordsPerSec: conc * perConc, servers: Math.max(1, conc), serviceTime: d, jobSize: batch, cs2: 0.3, perInstance: perConc, instances: conc, limitedBy };
        return env.upstreamPartitions ? applyHot(info, perConc * factor, env.hotShare) : info;
      },
      latency: (p) => {
        const batch = Math.max(1, num(p, "batchSize", 100));
        return { mean: num(p, "duration", 0.12) + num(p, "perRecordTime", 0.002) * batch, cv: 0.3, batchWindow: num(p, "batchWindow", 0) || undefined };
      },
      usage: (p, u) => {
        const batch = Math.max(1, num(p, "batchSize", 100));
        const invocations = u.records / batch;
        const d = num(p, "duration", 0.12) + num(p, "perRecordTime", 0.002) * batch;
        const gb = num(p, "memory", 1024e6) / 1e9;
        return (invocations / 1e6) * priceOf("aws.lambda.per_million", u.prices) + invocations * d * gb * priceOf("aws.lambda.gb_second", u.prices);
      },
      autoscale: (p) => ({
        min: 0,
        max: Math.max(1, num(p, "concurrencyLimit", 1000)),
        target: 1,
        interval: 10,
        readyDelay: 0,
        scaleDownDelay: 600,
        maxStepUp: 1000,
        rescalePause: 0,
        coldStart: num(p, "coldStart", 0.4),
      }),
    },
  }),
  defineType({
    type: "compute.llm_enrichment",
    family: "compute",
    kind: "server",
    title: "LLM enrichment",
    description: "Calls a hosted LLM per record or batch (classification, extraction, summaries). Bounded by requests/min, tokens/min and concurrency.",
    examples: ["Claude API", "Bedrock", "Vertex AI", "self-hosted inference"],
    icon: "brain-circuit",
    external: true,
    ports: ["errors"],
    params: [
      { key: "requestsPerMinute", label: "Requests per minute limit", kind: "rate", default: "1000/min", description: "Provider request rate limit." },
      { key: "tokensPerMinute", label: "Tokens per minute limit", kind: "number", default: "400k", description: "Provider input+output token rate limit per minute." },
      { key: "inputTokens", label: "Input tokens per record", kind: "number", default: 400, description: "Prompt tokens per record (instructions + record)." },
      { key: "outputTokens", label: "Output tokens per record", kind: "number", default: 60, description: "Generated tokens per record." },
      { key: "recordsPerRequest", label: "Records per request", kind: "integer", default: 1, min: 1, description: "Records batched into one request." },
      { key: "latency", label: "Request latency", kind: "duration", default: "1.5s", uncertainty: 0.4, description: "Time per request." },
      { key: "concurrency", label: "Max concurrency", kind: "integer", default: 50, min: 1, description: "Parallel in-flight requests.", tunable: { min: 1, max: 500, step: 5 } },
      { key: "priceInput", label: "USD per 1M input tokens", kind: "number", default: 3, description: "Input token price.", advanced: true },
      { key: "priceOutput", label: "USD per 1M output tokens", kind: "number", default: 15, description: "Output token price.", advanced: true },
      { key: "dpa", label: "Data processing agreement", kind: "boolean", default: false, description: "A DPA covers personal data sent to this provider." },
      { key: "providerRegion", label: "Provider region", kind: "enum", default: "us", options: ["us", "eu", "global"], description: "Where the provider processes data." },
      ...serverParams({ buffer: "60s" }),
    ],
    failureModes: [
      fm("rate-limited", "Rate limited (429)", "Backlog grows when demand exceeds requests/tokens per minute", "Batch records per request, raise limits, cache results"),
      fm("pii-leak", "Personal data to a third party", "PII sent to an external processor without a DPA", "Mask before enrichment or sign a DPA"),
    ],
    priceKeys: ["llm.input.per_mtok", "llm.output.per_mtok"],
    model: {
      instances: (p) => Math.max(1, num(p, "concurrency", 50)),
      capacity: (p) => {
        const rpr = Math.max(1, num(p, "recordsPerRequest", 1));
        const byReq = num(p, "requestsPerMinute", 1000 / 60) * rpr;
        const tokens = Math.max(1, num(p, "inputTokens", 400) + num(p, "outputTokens", 60));
        const byTok = num(p, "tokensPerMinute", 400_000) / 60 / tokens;
        const conc = Math.max(1, num(p, "concurrency", 50));
        const lat = Math.max(0.01, num(p, "latency", 1.5));
        const byConc = (conc * rpr) / lat;
        const cap = Math.min(byReq, byTok, byConc);
        const limitedBy = cap === byTok ? "tokens/minute limit" : cap === byReq ? "requests/minute limit" : "concurrency";
        return { recordsPerSec: cap, servers: conc, serviceTime: lat, jobSize: rpr, cs2: 0.25, limitedBy };
      },
      latency: (p) => ({ mean: num(p, "latency", 1.5), cv: 0.5 }),
      usage: (p, u) => (u.records * (num(p, "inputTokens", 400) * num(p, "priceInput", 3) + num(p, "outputTokens", 60) * num(p, "priceOutput", 15))) / 1e6,
    },
  }),
];
