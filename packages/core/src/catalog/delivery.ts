/**
 * Delivery semantics of each behaviour model: what happens to a record that arrives twice, which components
 * re-deliver input after a restart or a retry, and whether per-key order survives the hop. The guarantees analysis
 * (analysis/guarantees.ts) walks every path with these to tell exactly-once from at-least-once and to estimate
 * duplicates; it never special-cases a product, only these descriptors.
 *
 * Defaults are the product's out-of-the-box behaviour. The universal `writes` param overrides what a write does
 * (an INSERT pipeline into Postgres is `append`; an upsert on a key is `idempotent`), and stream processors take
 * `outputGuarantee: exactly_once` for transactional (two-phase-commit) sinks.
 */
import { bool, num, str } from "./common";
import type { Params } from "./types";

/** What a component does with a copy of a record it already received. */
export type WriteBehaviour =
  | "idempotent" // upsert / overwrite by key: the second copy changes nothing (dedupes)
  | "transactional" // accepts transactional writes: exactly-once when the writer commits atomically
  | "append" // stores every copy (raw files, logs, INSERT tables): duplicates persist for readers
  | "side_effect" // acts on every copy (sends a notification, calls an API): duplicates are user-visible
  | "pass"; // forwards records (processors, gateways): duplicates continue downstream

export type Ordering = "per_key" | "none";

export interface DeliverySemantics {
  writes: WriteBehaviour;
  /** Seconds of input re-processed after a restart (at-least-once processing, e.g. half a checkpoint interval). */
  replaySeconds?: number;
  /** Duplicates emitted per record received, from retries and redelivery in normal operation. */
  duplicateRate?: number;
  /** Why it re-delivers (shown with the estimate). */
  replayReason?: string;
  /** Re-delivers occasionally without a predictable rate (standard queues, producer retries). */
  occasionalDuplicates?: string;
  /** Output is committed transactionally (exactly-once) when the receiver is transactional. */
  transactionalOutput?: boolean;
  ordering: Ordering;
  orderingNote?: string;
  /** Keeps state such that out-of-order updates overwrite newer data (last-write-wins upserts). */
  lastWriteWins?: boolean;
  note?: string;
}

/** Kafka Connect commits source offsets every offset.flush.interval.ms (default 60 s). */
const CONNECT_OFFSET_FLUSH = 60;

const writesParam = (p: Params, fallback: WriteBehaviour): WriteBehaviour => {
  const w = str(p, "writes", "auto");
  return w === "idempotent" || w === "append" || w === "side_effect" ? w : fallback;
};

const restartReplay = (p: Params, fallback: number) => num(p, "checkpointInterval", fallback) / 2;

type SemanticsFn = (p: Params) => DeliverySemantics;

const pass = (ordering: Ordering, extra: Partial<DeliverySemantics> = {}): SemanticsFn => (p) => ({ writes: writesParam(p, "pass"), ordering, ...extra });

/** Delivery semantics per base type. Types without an entry forward records (`pass`) and keep no order. */
export const DELIVERY: Record<string, SemanticsFn> = {
  "source.events": () => ({ writes: "pass", ordering: "per_key", note: "client SDKs can re-send after timeouts: dedupe on an event id where that matters" }),
  "source.iot": () => ({ writes: "pass", ordering: "per_key", note: "MQTT QoS 1 re-sends unacknowledged messages: dedupe on a message id where that matters" }),
  "source.cdc": () => ({ writes: "pass", ordering: "per_key", note: "row changes in commit (LSN) order: per-key order matters downstream" }),
  "source.saas_api": () => ({ writes: "pass", ordering: "none" }),
  "source.files": () => ({ writes: "pass", ordering: "none" }),

  "ingest.debezium": (p) => ({
    writes: "pass",
    ordering: "per_key",
    replaySeconds: bool(p, "exactlyOnce", false) ? 0 : CONNECT_OFFSET_FLUSH / 2,
    replayReason: "re-reads changes since the last committed offset after a restart (Kafka Connect flushes offsets every 60 s)",
    note: "exactly-once source connectors need Kafka Connect EOS (KIP-618) and Debezium 2.x",
  }),
  "ingest.elt": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", note: "merges each sync by primary key" }),
  "ingest.firehose": (p) => ({ writes: writesParam(p, "pass"), ordering: "none", occasionalDuplicates: "re-delivers a buffer when the destination does not acknowledge it", orderingNote: "buffers are flushed by size or time, not by key" }),
  "ingest.gateway": pass("none", { orderingNote: "concurrent requests from one client can be served out of order" }),
  "ingest.router": pass("none", { occasionalDuplicates: "event buses deliver to targets at least once", orderingNote: "event buses do not order deliveries" }),

  "stream.kafka": (p) => ({ writes: writesParam(p, "transactional"), ordering: "per_key", orderingNote: "ordered within a partition (records keyed by entity)" }),
  "stream.kinesis": (p) => ({ writes: writesParam(p, "append"), ordering: "per_key", occasionalDuplicates: "producer retries create duplicate records (no idempotent producer)" }),
  "stream.pubsub": (p) => ({
    writes: writesParam(p, "append"),
    ordering: bool(p, "orderingKeys", false) ? "per_key" : "none",
    occasionalDuplicates: bool(p, "exactlyOnceDelivery", false) ? undefined : "at-least-once delivery: messages redelivered after ack deadlines",
    orderingNote: "unordered unless ordering keys are enabled",
  }),
  "queue.sqs": (p) =>
    bool(p, "fifo", false)
      ? { writes: writesParam(p, "idempotent"), ordering: "per_key", note: "FIFO queues deduplicate within 5 minutes and order per message group" }
      : { writes: writesParam(p, "append"), ordering: "none", occasionalDuplicates: "standard queues deliver at least once (occasional duplicate copies)", orderingNote: "standard queues are best-effort ordered" },

  "compute.flink": (p) => ({
    writes: writesParam(p, "pass"),
    ordering: "per_key",
    replaySeconds: restartReplay(p, 60),
    replayReason: "restores the last checkpoint after a restart and re-emits everything processed since",
    transactionalOutput: str(p, "outputGuarantee", "at_least_once") === "exactly_once",
  }),
  "compute.spark_streaming": (p) => ({
    writes: writesParam(p, "pass"),
    ordering: "per_key",
    replaySeconds: num(p, "triggerInterval", 10),
    replayReason: "re-runs the uncommitted micro-batch after a restart",
    transactionalOutput: str(p, "outputGuarantee", "at_least_once") === "exactly_once",
  }),
  "compute.k8s_service": (p) => ({
    writes: writesParam(p, "pass"),
    ordering: num(p, "replicas", 1) > 1 || num(p, "concurrencyPerReplica", 1) > 1 || num(p, "retries", 0) > 0 ? "none" : "per_key",
    orderingNote: "parallel replicas and retries process records out of order",
    occasionalDuplicates: num(p, "retries", 0) > 0 ? "callers retry after timeouts although the first attempt may have succeeded" : undefined,
  }),
  "compute.lambda": (p) => ({
    writes: writesParam(p, "pass"),
    ordering: num(p, "parallelizationFactor", 1) >= 1 ? "per_key" : "none",
    orderingNote: "ordered per shard key on stream sources; unordered on queues",
    // A failed record makes the whole batch retry (without ReportBatchItemFailures): batchSize − 1 records re-processed.
    duplicateRate: num(p, "errorRate", 0) * Math.max(0, num(p, "batchSize", 1) - 1),
    replayReason: "a failing record retries its whole batch (no partial batch responses)",
  }),
  "compute.llm_enrichment": pass("none", { orderingNote: "concurrent requests complete out of order" }),

  "batch.spark": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", note: "overwrites its output partition on every run" }),
  "batch.dbt_model": (p) => {
    const mat = str(p, "materialization", "table");
    return { writes: writesParam(p, mat === "incremental" ? "append" : "idempotent"), ordering: "per_key", note: mat === "incremental" ? "incremental models append unless unique_key / merge is configured" : "rebuilt from its inputs on every run" };
  },
  "batch.python": (p) => ({ writes: writesParam(p, "append"), ordering: "none" }),

  "storage.s3": (p) => ({ writes: writesParam(p, "append"), ordering: "none", note: "every delivery becomes a new object" }),
  "storage.iceberg": (p) => ({ writes: writesParam(p, "transactional"), ordering: "per_key", note: "atomic snapshot commits: exactly-once with a two-phase-commit writer" }),
  "storage.warehouse_table": (p) => ({ writes: writesParam(p, "append"), ordering: "none" }),
  "storage.postgres": (p) => ({ writes: writesParam(p, "append"), ordering: "per_key", lastWriteWins: true, note: "assumes INSERT; set writes: idempotent for upserts on a key" }),
  "storage.redis": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", lastWriteWins: true }),
  "storage.clickhouse": (p) => ({ writes: writesParam(p, "append"), ordering: "none", note: "MergeTree keeps every row; ReplacingMergeTree dedupes eventually (set writes: idempotent)" }),
  "storage.nosql": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", lastWriteWins: true }),
  "storage.search": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", lastWriteWins: true, note: "documents indexed by id" }),
  "storage.vector": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", lastWriteWins: true }),

  "serving.reverse_etl": (p) => ({ writes: writesParam(p, "idempotent"), ordering: "per_key", lastWriteWins: true, note: "upserts by external id" }),
  "serving.alerts": (p) => ({ writes: writesParam(p, "side_effect"), ordering: "none", note: "every copy notifies someone; send a deduplication key to collapse repeats" }),
  "serving.app": (p) => ({ writes: writesParam(p, "side_effect"), ordering: "none" }),
  "serving.bi_dashboard": () => ({ writes: "append", ordering: "none", note: "reports count every copy in the tables they read" }),
};

export function deliverySemantics(typeId: string, p: Params): DeliverySemantics {
  const fn = DELIVERY[typeId];
  if (fn) return fn(p);
  return { writes: writesParam(p, "pass"), ordering: "none" };
}

export const WRITE_LABELS: Record<WriteBehaviour, string> = {
  idempotent: "idempotent (dedupes)",
  transactional: "transactional",
  append: "append (keeps copies)",
  side_effect: "side effect per copy",
  pass: "forwards",
};
