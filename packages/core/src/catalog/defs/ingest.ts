import { priceOf, SECONDS_PER_MONTH } from "../prices";
import { batchParams, containerHourly, defineType, fm, num, serverParams, str } from "../common";
import type { ComponentType } from "../types";

export const ingestTypes: ComponentType[] = [
  defineType({
    type: "ingest.debezium",
    family: "ingest",
    kind: "server",
    title: "CDC connector",
    description: "Log-based change data capture running on Kafka Connect. Reads the database log and publishes change events.",
    examples: ["Debezium", "Kafka Connect", "AWS DMS (CDC mode)"],
    icon: "git-branch",
    stateful: true,
    params: [
      {
        key: "tasks",
        label: "Tasks",
        kind: "integer",
        default: 1,
        min: 1,
        max: 64,
        description: "Parallel connector tasks. Note: the Postgres connector is single-task per database.",
        tunable: { min: 1, max: 16, step: 1 },
      },
      {
        key: "throughputPerTask",
        label: "Throughput per task",
        kind: "rate",
        default: "6k/s",
        uncertainty: 0.4,
        description: "Change events per second one task sustains (serialization, converters, SMTs).",
        provenance: "Engineering heuristic: 5-10k events/s per task with Avro/JSON converters",
      },
      { key: "latency", label: "Capture latency", kind: "duration", default: "80ms", description: "Log read + convert + produce latency." },
      { key: "exactlyOnce", label: "Exactly-once source", kind: "boolean", default: false, description: "Kafka Connect exactly-once source support (KIP-618, Debezium 2.x): offsets commit with the records, so a restart re-sends nothing.", advanced: true },
      ...serverParams({ buffer: "10s", mtbf: "30d", restart: "2m" }),
    ],
    failureModes: [
      fm("connector-restart", "Connector restart", "Task restarts replay from last committed offset (duplicates downstream)", "Idempotent consumers, exactly-once sinks"),
      fm("schema-change", "Schema change", "DDL on the source breaks deserialization downstream", "Schema registry with compatibility rules, DLQ on consumers"),
    ],
    priceKeys: ["aws.fargate.vcpu_hour", "aws.fargate.gb_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "tasks", 1)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "tasks", 1));
        const per = num(p, "throughputPerTask", 6000);
        return { recordsPerSec: n * per, servers: n, serviceTime: 1 / per, perInstance: per, instances: n, limitedBy: `${n} task(s) × ${per}/s` };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.08), cv: 0.6 }),
      hourly: (_p, s) => s.instances * containerHourly(2, 4, priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices)),
    },
  }),
  defineType({
    type: "ingest.elt",
    family: "ingest",
    kind: "batch",
    title: "ELT connector",
    description: "Scheduled extract-load sync from an API or database into a warehouse/lake, limited by the source API quota.",
    examples: ["Fivetran", "Airbyte", "Stitch", "dlt", "Meltano"],
    icon: "download",
    params: [
      {
        key: "vendor",
        label: "Pricing model",
        kind: "enum",
        default: "managed",
        options: ["managed", "per_row", "self_hosted"],
        description: "managed: priced per monthly active row (Fivetran). per_row: priced per row synced (Airbyte Cloud, Stitch). self_hosted: you pay the compute of the sync workers.",
      },
      { key: "syncEvery", label: "Sync frequency", kind: "duration", default: "1h", description: "Time between syncs (shorthand for schedule).", tunable: { min: 300, max: 86400, options: ["5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h"] } },
      {
        key: "rowsPerSec",
        label: "Load throughput",
        kind: "rate",
        default: "4k/s",
        uncertainty: 0.4,
        description: "Rows per second the connector writes when the source is not the bottleneck.",
      },
      {
        key: "apiRateLimit",
        label: "Source API quota",
        kind: "rate",
        default: "20/s",
        description: "Requests per second the source API allows the connector (0 = not API-bound, e.g. database sources).",
      },
      { key: "pageSize", label: "Records per request", kind: "number", default: 200, description: "Records returned per API page/bulk request." },
      { key: "setup", label: "Sync overhead", kind: "duration", default: "90s", description: "Connection, schema discovery and cursor bookkeeping per sync." },
      {
        key: "activeRows",
        label: "Monthly active rows",
        kind: "number",
        default: "5M",
        uncertainty: 0.4,
        description: "Distinct rows inserted or updated per month (what managed ELT bills: a row updated 100 times counts once).",
      },
      ...batchParams({ schedule: "", retries: 3, failureRate: 0.02 }),
    ],
    failureModes: [
      fm("quota-exhausted", "API quota exhausted", "Syncs run longer than their interval and fall behind", "Increase quota, reduce synced objects/columns, use bulk APIs"),
      fm("sync-overlap", "Overlapping syncs", "A sync is still running when the next one should start", "Lower frequency or raise throughput"),
    ],
    priceKeys: ["fivetran.mar.per_million", "elt.rows.per_million", "aws.fargate.vcpu_hour"],
    model: {
      usage: (p, u) => (str(p, "vendor", "managed") === "per_row" ? (u.records / 1e6) * priceOf("elt.rows.per_million", u.prices) : 0),
      batch: {
        work: (p, input) => {
          const quota = num(p, "apiRateLimit", 0) > 0 ? num(p, "apiRateLimit") * Math.max(1, num(p, "pageSize", 200)) : Infinity;
          const rate = Math.max(1e-9, Math.min(num(p, "rowsPerSec", 4000), quota));
          return { seconds: input.records / rate, overhead: num(p, "setup", 90), scannedBytes: 0 };
        },
        runCost: (p, seconds, prices) => {
          if (str(p, "vendor", "managed") === "self_hosted") return (seconds / 3600) * containerHourly(2, 4, priceOf("aws.fargate.vcpu_hour", prices), priceOf("aws.fargate.gb_hour", prices));
          if (str(p, "vendor", "managed") === "per_row") return 0; // billed per synced row in usage()
          // Monthly-active-row billing spread over the month's syncs.
          const monthly = (num(p, "activeRows", 5e6) / 1e6) * priceOf("fivetran.mar.per_million", prices);
          return monthly * (Math.max(60, num(p, "syncEvery", 3600)) / SECONDS_PER_MONTH);
        },
      },
    },
  }),
  defineType({
    type: "ingest.firehose",
    family: "ingest",
    kind: "server",
    title: "Buffered delivery stream",
    description: "Managed buffering delivery into object storage or a warehouse. Batches by size or time before writing.",
    examples: ["Amazon Data Firehose", "Kafka Connect S3 sink", "Snowpipe Streaming buffer"],
    icon: "funnel",
    params: [
      { key: "bufferInterval", label: "Buffer interval", kind: "duration", default: "60s", description: "Max time records wait before a flush (0-900s)." },
      { key: "bufferSize", label: "Buffer size", kind: "size", default: "64MB", description: "Flush when this many bytes are buffered." },
      {
        key: "throughputQuota",
        label: "Throughput quota",
        kind: "byteRate",
        default: "5MB/s",
        description: "Ingest quota of the delivery stream (default 5 MiB/s in large AWS regions; raise via support).",
        provenance: "AWS Data Firehose default direct-PUT quotas",
      },
      { key: "recordQuota", label: "Record quota", kind: "rate", default: "500k/s", description: "Records per second quota." },
      ...serverParams({ buffer: "30s" }),
    ],
    failureModes: [
      fm("quota-throttling", "Quota throttling", "Producers get throttled when throughput exceeds the stream quota", "Request quota increases, use multiple streams, aggregate records"),
      fm("small-records-cost", "Small-record billing", "Ingestion billed in 5 KB increments: tiny records cost far more than their bytes", "Aggregate records before sending (KPL aggregation)"),
    ],
    priceKeys: ["aws.firehose.gb"],
    model: {
      capacity: (p, env) => {
        const byRecords = num(p, "recordQuota", 500_000);
        const byBytes = num(p, "throughputQuota", 5e6) / Math.max(1, env.avgRecordSize);
        const cap = Math.min(byRecords, byBytes);
        return { recordsPerSec: cap, servers: 64, serviceTime: 64 / cap, limitedBy: byBytes < byRecords ? "byte quota" : "record quota" };
      },
      latency: (p, env) => {
        const interval = num(p, "bufferInterval", 60);
        const byteRate = (env.arrivalRate ?? 0) * env.avgRecordSize;
        const sizeWindow = byteRate > 0 ? num(p, "bufferSize", 64e6) / byteRate : Infinity;
        return { mean: 0.5, cv: 0.5, batchWindow: Math.min(interval, sizeWindow) };
      },
      usage: (p, u) => {
        const perRecord = u.records > 0 ? u.bytes / u.records : 0;
        const billedPerRecord = Math.ceil(Math.max(1, perRecord) / 5000) * 5000;
        return ((u.records * billedPerRecord) / 1e9) * priceOf("aws.firehose.gb", u.prices);
      },
    },
  }),
  defineType({
    type: "ingest.gateway",
    family: "ingest",
    kind: "server",
    title: "Ingestion API",
    description: "HTTP collection endpoint in front of the pipeline (API gateway + collector).",
    examples: ["API Gateway", "ALB + collector", "Snowplow collector", "Kong"],
    icon: "globe",
    params: [
      {
        key: "throttleRate",
        label: "Throttle rate",
        kind: "rate",
        default: "10k/s",
        description: "Requests/s the gateway admits (API Gateway default account throttle: 10k rps).",
        provenance: "AWS API Gateway default quotas",
        tunable: { min: 1000, max: 200000, step: 1000 },
      },
      { key: "eventsPerRequest", label: "Events per request", kind: "number", default: 1, description: "Events batched per HTTP request by clients." },
      { key: "latency", label: "Request latency", kind: "duration", default: "30ms", description: "Gateway + collector latency." },
      ...serverParams({ buffer: "2s" }),
    ],
    failureModes: [fm("429", "Throttling (HTTP 429)", "Clients retry or drop events when the gateway throttles", "Batch events per request, raise throttle limits")],
    priceKeys: ["aws.apigw.http.per_million"],
    model: {
      capacity: (p) => {
        const perReq = Math.max(1, num(p, "eventsPerRequest", 1));
        const cap = num(p, "throttleRate", 10000) * perReq;
        const lat = Math.max(0.001, num(p, "latency", 0.03));
        return { recordsPerSec: cap, servers: Math.max(1, Math.round((cap / perReq) * lat)), serviceTime: lat, jobSize: perReq, limitedBy: "throttle rate" };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.03), cv: 0.5 }),
      usage: (p, u) => ((u.records / Math.max(1, num(p, "eventsPerRequest", 1))) / 1e6) * priceOf("aws.apigw.http.per_million", u.prices),
    },
  }),
  defineType({
    type: "ingest.router",
    family: "ingest",
    kind: "server",
    title: "Event router / collector",
    description:
      "Stateless routing, filtering and light transformation between systems: managed event buses billed per event, or collector fleets (log/metric shippers, connectors) billed per replica.",
    examples: ["Amazon EventBridge", "Azure Event Grid", "Redpanda Connect", "Vector", "Fluent Bit", "Logstash", "Apache NiFi"],
    icon: "route",
    ports: ["errors"],
    params: [
      {
        key: "billing",
        label: "Billing",
        kind: "enum",
        default: "per_event",
        options: ["per_event", "replicas"],
        description: "per_event: managed bus billed per event (chunked by event size). replicas: you run the collector fleet.",
      },
      { key: "maxRate", label: "Throughput quota", kind: "rate", default: "10k/s", description: "per_event: events/s the bus admits (EventBridge PutEvents default in large regions).", provenance: "AWS EventBridge default quotas" },
      { key: "eventUnit", label: "Billing chunk", kind: "size", default: "64KB", description: "per_event: events are billed in chunks of this size.", advanced: true },
      { key: "replicas", label: "Replicas", kind: "integer", default: 2, min: 1, description: "replicas: collector instances.", tunable: { min: 1, max: 64, step: 1 } },
      { key: "throughputPerReplica", label: "Throughput per replica", kind: "rate", default: "25k/s", uncertainty: 0.4, description: "replicas: events/s one instance routes (depends on transforms and sinks)." },
      { key: "cpu", label: "vCPU per replica", kind: "number", default: 1, description: "replicas: container size.", advanced: true },
      { key: "memory", label: "Memory per replica (GB)", kind: "number", default: 2, description: "replicas: container size.", advanced: true },
      { key: "latency", label: "Routing latency", kind: "duration", default: "20ms", description: "Added per event (managed buses are slower than in-process collectors)." },
      ...serverParams({ buffer: "10s" }),
    ],
    failureModes: [
      fm("bus-throttling", "Bus throttling", "Put requests are throttled above the quota and producers retry", "Batch events, request quota increases, shard across buses"),
      fm("rule-fanout", "Rule fan-out cost", "Every matched rule/target multiplies deliveries and cost", "Filter early, consolidate targets"),
    ],
    priceKeys: ["aws.eventbridge.per_million", "aws.fargate.vcpu_hour", "aws.fargate.gb_hour"],
    model: {
      instances: (p) => (str(p, "billing", "per_event") === "replicas" ? Math.max(1, num(p, "replicas", 2)) : 1),
      capacity: (p, env) => {
        const lat = Math.max(0.001, num(p, "latency", 0.02));
        if (str(p, "billing", "per_event") === "replicas") {
          const n = env.instances ?? Math.max(1, num(p, "replicas", 2));
          const per = num(p, "throughputPerReplica", 25000);
          return { recordsPerSec: n * per, servers: n * 8, serviceTime: 8 / per, perInstance: per, instances: n, limitedBy: `${n} replica(s)` };
        }
        const cap = num(p, "maxRate", 10000);
        return { recordsPerSec: cap, servers: Math.max(1, Math.round(cap * lat)), serviceTime: lat, limitedBy: "bus quota" };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.02), cv: 0.6 }),
      hourly: (p, s) =>
        str(p, "billing", "per_event") === "replicas"
          ? s.instances * containerHourly(num(p, "cpu", 1), num(p, "memory", 2), priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices))
          : 0,
      usage: (p, u) => {
        if (str(p, "billing", "per_event") === "replicas" || u.records <= 0) return 0;
        const unit = Math.max(1, num(p, "eventUnit", 64 * 1024));
        const chunks = Math.ceil(Math.max(1, u.bytes / u.records) / unit);
        return ((u.records * chunks) / 1e6) * priceOf("aws.eventbridge.per_million", u.prices);
      },
    },
  }),
];
