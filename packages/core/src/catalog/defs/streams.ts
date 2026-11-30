import { priceOf } from "../prices";
import { bool, costFactorParam, defineType, fm, num, str } from "../common";
import type { ComponentType } from "../types";

const retentionParam = (def: string, desc: string) => ({
  key: "retention",
  label: "Retention",
  kind: "duration" as const,
  default: def,
  description: desc,
  tunable: { min: 3600, max: 30 * 86400, options: ["1h", "6h", "24h", "3d", "7d", "14d", "30d"] },
});

export const streamTypes: ComponentType[] = [
  defineType({
    type: "stream.kafka",
    family: "stream",
    kind: "log",
    title: "Kafka",
    description:
      "Partitioned, replicated log. Each consumer group has its own cursor; partitions cap consumer parallelism; data older than retention is deleted even if unread.",
    examples: ["Apache Kafka", "Amazon MSK", "Redpanda", "Confluent (self-managed)"],
    icon: "layers",
    stateful: true,
    params: [
      {
        key: "partitions",
        label: "Partitions",
        kind: "integer",
        default: 12,
        min: 1,
        max: 4096,
        description: "Partitions of the topic. Max useful consumer parallelism per group; hot keys concentrate on one partition.",
        tunable: { min: 3, max: 512, scale: "pow2" },
      },
      {
        key: "brokers",
        label: "Brokers",
        kind: "integer",
        default: 3,
        min: 1,
        max: 200,
        description: "Broker count.",
        tunable: { min: 3, max: 30, step: 1 },
      },
      {
        key: "brokerThroughput",
        label: "Produce throughput per broker",
        kind: "byteRate",
        default: "40MB/s",
        uncertainty: 0.35,
        description: "Sustained produce MB/s one broker handles including replication traffic (instance type and RF dependent).",
        provenance: "Engineering heuristic for m5.large-class brokers with RF=3",
      },
      { key: "replication", label: "Replication factor", kind: "integer", default: 3, min: 1, max: 5, description: "Copies of each partition." },
      retentionParam("3d", "Time-based retention. Consumers lagging more than this lose data."),
      {
        key: "produceLatency",
        label: "Produce latency",
        kind: "duration",
        default: "6ms",
        description: "Mean acknowledged-produce latency (acks=all). Object-storage-backed Kafka (WarpStream, Kafka diskless) is in the hundreds of ms.",
        advanced: true,
      },
      {
        key: "brokerHourly",
        label: "Broker hourly price",
        kind: "number",
        default: 0.21,
        description: "USD per broker-hour (MSK kafka.m5.large by default).",
        provenance: "AWS MSK public pricing",
        advanced: true,
      },
      costFactorParam,
    ],
    failureModes: [
      fm("consumer-lag", "Consumer lag", "Lag grows when consumers are slower than producers", "Scale consumers up to partition count, add partitions ahead of growth"),
      fm("retention-loss", "Data loss through retention", "Lag exceeds retention and unread data is deleted", "Retention ≥ worst-case consumer outage + catch-up time; alert on lag age"),
      fm("hot-partition", "Hot partition", "One partition receives a disproportionate share (skewed keys) and its consumer saturates", "Better partition keys, key salting, more partitions"),
      fm("broker-loss", "Broker loss", "Partition leaders move; under-replicated partitions; RF=1 means unavailable data", "RF ≥ 3 across AZs, min.insync.replicas=2"),
    ],
    priceKeys: ["aws.msk.broker_hour.m5_large", "aws.msk.storage.gb_month"],
    model: {
      log: {
        ingest: (p, env) => {
          const bytes = Math.max(1, num(p, "brokers", 3)) * num(p, "brokerThroughput", 40e6);
          return { recordsPerSec: bytes / Math.max(1, env.avgRecordSize), limitedBy: `${num(p, "brokers", 3)} brokers × broker throughput` };
        },
        readPerConsumer: (p, env) => (2 * Math.max(1, num(p, "brokers", 3)) * num(p, "brokerThroughput", 40e6)) / Math.max(1, env.avgRecordSize),
        partitions: (p) => Math.max(1, num(p, "partitions", 12)),
        retention: (p) => num(p, "retention", 3 * 86400),
        replication: (p) => Math.max(1, num(p, "replication", 3)),
        produceLatency: (p) => ({ mean: num(p, "produceLatency", 0.006), cv: 0.8 }),
        storagePrice: (_p, prices) => priceOf("aws.msk.storage.gb_month", prices),
        hourly: (p) => Math.max(1, num(p, "brokers", 3)) * num(p, "brokerHourly", 0.21),
        erasure: "retention-only",
      },
    },
  }),
  defineType({
    type: "stream.kinesis",
    family: "stream",
    kind: "log",
    title: "Kinesis Data Streams",
    description:
      "Sharded stream. Provisioned shards accept 1 MB/s or 1,000 records/s each and serve 2 MB/s shared by all standard consumers (enhanced fan-out gives each consumer its own 2 MB/s).",
    examples: ["Amazon Kinesis Data Streams", "Azure Event Hubs (similar model)"],
    icon: "waves",
    stateful: true,
    params: [
      {
        key: "mode",
        label: "Capacity mode",
        kind: "enum",
        default: "provisioned",
        options: ["provisioned", "on_demand"],
        description: "provisioned: you choose shards. on_demand: AWS scales shards (pay per GB).",
      },
      {
        key: "shards",
        label: "Shards",
        kind: "integer",
        default: 4,
        min: 1,
        max: 10000,
        description: "Provisioned shards: each takes 1 MB/s or 1,000 records/s in, 2 MB/s out.",
        provenance: "AWS Kinesis service limits",
        tunable: { min: 1, max: 512, scale: "pow2" },
      },
      {
        key: "fanOut",
        label: "Consumer type",
        kind: "enum",
        default: "shared",
        options: ["shared", "enhanced"],
        description: "shared: 2 MB/s per shard split across consumers, ~200ms polling. enhanced: 2 MB/s per shard per consumer, push ~70ms.",
      },
      retentionParam("24h", "Default 24h (up to 365d at extra cost)."),
      costFactorParam,
    ],
    failureModes: [
      fm("throughput-exceeded", "ProvisionedThroughputExceeded", "Producers throttled when a shard exceeds 1 MB/s or 1,000 rec/s", "More shards, better partition keys, record aggregation"),
      fm("iterator-age", "Iterator age growing", "Consumers fall behind; data expires after retention", "Enhanced fan-out, more shards, faster consumers"),
    ],
    priceKeys: ["aws.kinesis.shard_hour", "aws.kinesis.put_unit.per_million", "aws.kinesis.ondemand.gb_in"],
    model: {
      log: {
        ingest: (p, env) => {
          if (str(p, "mode", "provisioned") === "on_demand") {
            return { recordsPerSec: 200e6 / Math.max(1, env.avgRecordSize), limitedBy: "on-demand default write limit (200 MB/s)" };
          }
          const shards = Math.max(1, num(p, "shards", 4));
          const perShard = Math.min(1000, 1e6 / Math.max(1, env.avgRecordSize));
          return { recordsPerSec: shards * perShard, limitedBy: perShard < 1000 ? "1 MB/s per shard" : "1,000 records/s per shard" };
        },
        readPerConsumer: (p, env) => {
          const shards = str(p, "mode", "provisioned") === "on_demand" ? 200 : Math.max(1, num(p, "shards", 4));
          const total = (shards * 2e6) / Math.max(1, env.avgRecordSize);
          return str(p, "fanOut", "shared") === "enhanced" ? total : total / Math.max(1, env.consumers ?? 1);
        },
        partitions: (p) => (str(p, "mode", "provisioned") === "on_demand" ? undefined : Math.max(1, num(p, "shards", 4))),
        retention: (p) => num(p, "retention", 86400),
        replication: () => 3,
        produceLatency: (p) => (str(p, "fanOut", "shared") === "enhanced" ? { mean: 0.07, cv: 0.4 } : { mean: 0.25, cv: 0.6 }),
        storagePrice: () => 0,
        hourly: (p, prices) => {
          if (str(p, "mode", "provisioned") === "on_demand") return priceOf("aws.kinesis.ondemand.stream_hour", prices);
          const shards = Math.max(1, num(p, "shards", 4));
          const extended = num(p, "retention", 86400) > 86400 ? priceOf("aws.kinesis.extended_retention.shard_hour", prices) : 0;
          return shards * (priceOf("aws.kinesis.shard_hour", prices) + extended);
        },
        writeCost: (p, records, bytes, prices) => {
          if (str(p, "mode", "provisioned") === "on_demand") return (bytes / 1e9) * priceOf("aws.kinesis.ondemand.gb_in", prices);
          const perRecord = records > 0 ? bytes / records : 0;
          const units = records * Math.max(1, Math.ceil(perRecord / 25000));
          return (units / 1e6) * priceOf("aws.kinesis.put_unit.per_million", prices);
        },
        readCost: (p, _records, bytes, prices) =>
          str(p, "mode", "provisioned") === "on_demand" ? (bytes / 1e9) * priceOf("aws.kinesis.ondemand.gb_out", prices) : 0,
        erasure: "retention-only",
      },
    },
  }),
  defineType({
    type: "stream.pubsub",
    family: "stream",
    kind: "log",
    title: "Pub/Sub",
    description: "Serverless topic/subscription messaging. No partitions to manage; throughput billed per TiB published and delivered.",
    examples: ["Google Cloud Pub/Sub", "Azure Service Bus topics"],
    icon: "radio-tower",
    params: [
      retentionParam("7d", "Unacknowledged message retention per subscription (max 7d by default)."),
      { key: "orderingKeys", label: "Ordering keys", kind: "boolean", default: false, description: "Publish with ordering keys: messages with the same key are delivered in order.", advanced: true },
      { key: "exactlyOnceDelivery", label: "Exactly-once delivery", kind: "boolean", default: false, description: "Pull subscriptions with exactly-once delivery: no redelivery of acknowledged messages.", advanced: true },
      costFactorParam,
    ],
    failureModes: [fm("backlog", "Subscription backlog", "Oldest unacked message age grows", "Scale subscribers, flow control, dead-letter topics")],
    priceKeys: ["gcp.pubsub.tib"],
    model: {
      log: {
        ingest: (_p, env) => ({ recordsPerSec: 1e9 / Math.max(1, env.avgRecordSize), limitedBy: "regional quota (~1 GB/s)" }),
        readPerConsumer: (_p, env) => 1e9 / Math.max(1, env.avgRecordSize),
        partitions: () => undefined,
        retention: (p) => num(p, "retention", 7 * 86400),
        replication: () => 1,
        produceLatency: () => ({ mean: 0.06, cv: 0.6 }),
        storagePrice: () => 0,
        writeCost: (_p, records, bytes, prices) => (Math.max(bytes, records * 1000) / 2 ** 40) * priceOf("gcp.pubsub.tib", prices),
        readCost: (_p, records, bytes, prices) => (Math.max(bytes, records * 1000) / 2 ** 40) * priceOf("gcp.pubsub.tib", prices),
        erasure: "retention-only",
      },
    },
  }),
  defineType({
    type: "queue.sqs",
    family: "stream",
    kind: "log",
    title: "Message queue",
    description: "Managed queue with per-message visibility. Standard queues scale without partitions; FIFO queues cap throughput.",
    examples: ["Amazon SQS", "RabbitMQ (as a DLQ)", "Azure Queue Storage"],
    icon: "inbox",
    params: [
      {
        key: "fifo",
        label: "FIFO queue",
        kind: "boolean",
        default: false,
        description: "FIFO queues: 300 messages/s (3,000 with batching) unless high-throughput mode is enabled.",
      },
      { key: "batchSize", label: "Messages per request", kind: "integer", default: 10, min: 1, max: 10, description: "SendMessageBatch / ReceiveMessage batch size." },
      retentionParam("4d", "Message retention (1 minute to 14 days)."),
      costFactorParam,
    ],
    failureModes: [
      fm("poison-message", "Poison message", "A message fails repeatedly and is redelivered until maxReceiveCount", "Redrive policy to a dead-letter queue"),
      fm("message-expiry", "Message expiry", "Messages older than retention are deleted unread", "Retention ≥ consumer outage tolerance"),
    ],
    priceKeys: ["aws.sqs.per_million"],
    model: {
      log: {
        ingest: (p, env) =>
          bool(p, "fifo")
            ? { recordsPerSec: 300 * Math.max(1, num(p, "batchSize", 10)), limitedBy: "FIFO throughput limit" }
            : { recordsPerSec: 1e9 / Math.max(1, env.avgRecordSize), limitedBy: "effectively unlimited" },
        readPerConsumer: (p, env) => (bool(p, "fifo") ? 300 * Math.max(1, num(p, "batchSize", 10)) : 1e9 / Math.max(1, env.avgRecordSize)),
        partitions: () => undefined,
        retention: (p) => num(p, "retention", 4 * 86400),
        replication: () => 1,
        produceLatency: () => ({ mean: 0.1, cv: 0.7 }),
        storagePrice: () => 0,
        writeCost: (p, records, bytes, prices) => {
          const chunks = records * Math.max(1, Math.ceil((records > 0 ? bytes / records : 0) / 65536));
          return (chunks / Math.max(1, num(p, "batchSize", 10)) / 1e6) * priceOf("aws.sqs.per_million", prices);
        },
        // receive + delete
        readCost: (p, records, _bytes, prices) => ((2 * records) / Math.max(1, num(p, "batchSize", 10)) / 1e6) * priceOf("aws.sqs.per_million", prices),
        erasure: "retention-only",
      },
    },
  }),
];
