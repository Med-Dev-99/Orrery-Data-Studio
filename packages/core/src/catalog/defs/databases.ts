import { priceOf } from "../prices";
import { applyHot, defineType, fm, num, serverParams, str } from "../common";
import type { ComponentType, Params } from "../types";

/** Capacity units one record consumes: size rounded up to the unit size, times units per write. */
function unitsPerRecord(p: Params, avgRecordSize: number): number {
  const unit = Math.max(1, num(p, "writeUnitSize", 1024));
  return Math.ceil(Math.max(1, avgRecordSize) / unit) * Math.max(0.01, num(p, "unitsPerWrite", 1));
}

const unitPriceParam = (what: string) => ({
  key: "unitPrice",
  label: "Unit price override",
  kind: "number" as const,
  default: 0,
  min: 0,
  description: `USD ${what}. 0 = price book (shown with provenance).`,
  advanced: true,
});

export const databaseTypes: ComponentType[] = [
  defineType({
    type: "storage.nosql",
    family: "storage",
    kind: "server",
    title: "NoSQL / wide-column database",
    description:
      "Key-value, document or wide-column database for high write rates. Capacity comes from on-demand quotas, provisioned write units or nodes; every partition (key) has its own ceiling, so skewed keys throttle long before the table is full.",
    examples: ["Amazon DynamoDB", "Apache Cassandra", "ScyllaDB", "Google Bigtable", "Azure Cosmos DB", "MongoDB Atlas", "Firestore"],
    icon: "key-round",
    keyed: true,
    stateful: true,
    params: [
      {
        key: "billing",
        label: "Capacity mode",
        kind: "enum",
        default: "on_demand",
        options: ["on_demand", "provisioned", "nodes"],
        description: "on_demand: pay per write unit up to a quota. provisioned: pay for write units/s reserved. nodes: pay per node (self-managed or node-priced services).",
      },
      { key: "maxWriteRate", label: "On-demand ceiling", kind: "rate", default: "40k/s", description: "on_demand: write units/s the table accepts (account/table quota).", provenance: "DynamoDB default table quota" },
      { key: "writeCapacity", label: "Provisioned write units/s", kind: "rate", default: "5k/s", description: "provisioned: reserved write units per second.", tunable: { min: 500, max: 512000, scale: "pow2" } },
      { key: "nodes", label: "Nodes", kind: "integer", default: 3, min: 1, description: "nodes: cluster size.", tunable: { min: 1, max: 96, step: 1 } },
      { key: "writesPerNode", label: "Write units/s per node", kind: "rate", default: "15k/s", uncertainty: 0.4, description: "nodes: sustained write units per node at your replication/consistency settings." },
      { key: "writeUnitSize", label: "Write unit size", kind: "size", default: "1KB", description: "Item size covered by one write unit (DynamoDB 1 KB).", advanced: true },
      { key: "unitsPerWrite", label: "Units per write unit", kind: "number", default: 1, description: "Capacity units charged per write unit (Cosmos DB ≈ 5 RU per KB with default indexing).", advanced: true },
      { key: "partitionLimit", label: "Per-partition ceiling", kind: "rate", default: "1k/s", description: "Write units/s one partition (and therefore one key) accepts. 0 = no per-key limit.", provenance: "DynamoDB partition limit" },
      { key: "writeLatency", label: "Write latency", kind: "duration", default: "6ms", description: "Per-write latency." },
      { key: "storageGb", label: "Stored data (GB)", kind: "number", default: 100, description: "Data stored (storage is billed separately in on-demand/provisioned modes)." },
      unitPriceParam("per million write units (on_demand), per write-unit-hour (provisioned) or per node-hour (nodes)"),
      ...serverParams({ buffer: "5s", restart: "2m" }),
    ],
    failureModes: [
      fm("hot-partition", "Hot partition throttling", "Writes to popular keys are throttled while the table as a whole is idle", "Higher-cardinality keys, write sharding (key suffixes), caching hot items"),
      fm("capacity-throttling", "Capacity throttling", "Provisioned capacity is exceeded at peaks", "On-demand mode or auto scaling with headroom"),
    ],
    priceKeys: ["aws.dynamodb.ondemand.wru.per_million", "aws.dynamodb.provisioned.wcu_hour", "aws.ec2.i4i_xlarge.hour", "aws.dynamodb.storage.gb_month"],
    model: {
      instances: (p) => {
        const billing = str(p, "billing", "on_demand");
        if (billing === "nodes") return Math.max(1, num(p, "nodes", 3));
        const units = billing === "provisioned" ? num(p, "writeCapacity", 5000) : num(p, "maxWriteRate", 40000);
        const limit = num(p, "partitionLimit", 1000);
        return limit > 0 ? Math.max(1, Math.ceil(units / limit)) : 1;
      },
      capacity: (p, env) => {
        const upr = unitsPerRecord(p, env.avgRecordSize);
        const billing = str(p, "billing", "on_demand");
        let units: number;
        let limitedBy: string;
        let instances = 1;
        if (billing === "nodes") {
          instances = env.instances ?? Math.max(1, num(p, "nodes", 3));
          units = instances * num(p, "writesPerNode", 15000);
          limitedBy = `${instances} node(s)`;
        } else if (billing === "provisioned") {
          units = num(p, "writeCapacity", 5000);
          limitedBy = "provisioned write units";
        } else {
          units = num(p, "maxWriteRate", 40000);
          limitedBy = "on-demand quota";
        }
        const rate = units / upr;
        const st = Math.max(0.0005, num(p, "writeLatency", 0.006));
        const info = { recordsPerSec: rate, servers: Math.max(1, Math.round(rate * st)), serviceTime: st, limitedBy, instances };
        const limit = num(p, "partitionLimit", 1000);
        if (billing !== "nodes" && limit > 0) return applyHot({ ...info, perInstance: limit / upr }, limit / upr, env.hotShare);
        return billing === "nodes" ? applyHot({ ...info, perInstance: rate / instances }, rate / instances, env.hotShare) : info;
      },
      latency: (p) => ({ mean: num(p, "writeLatency", 0.006), cv: 0.6 }),
      hourly: (p, s) => {
        const billing = str(p, "billing", "on_demand");
        const override = num(p, "unitPrice", 0);
        const storage = (num(p, "storageGb", 100) * priceOf("aws.dynamodb.storage.gb_month", s.prices)) / 730;
        if (billing === "nodes") return s.instances * (override || priceOf("aws.ec2.i4i_xlarge.hour", s.prices));
        if (billing === "provisioned") return num(p, "writeCapacity", 5000) * (override || priceOf("aws.dynamodb.provisioned.wcu_hour", s.prices)) + storage;
        return storage;
      },
      usage: (p, u) => {
        if (str(p, "billing", "on_demand") !== "on_demand" || u.records <= 0) return 0;
        const units = u.records * unitsPerRecord(p, u.bytes / u.records);
        return (units / 1e6) * (num(p, "unitPrice", 0) || priceOf("aws.dynamodb.ondemand.wru.per_million", u.prices));
      },
    },
  }),
  defineType({
    type: "storage.search",
    family: "storage",
    kind: "server",
    title: "Search & log analytics",
    description:
      "Inverted-index store for search, observability and log analytics. Indexing is CPU-bound (each replica re-indexes), and documents become searchable only after the refresh interval.",
    examples: ["Elasticsearch", "Amazon OpenSearch Service", "OpenSearch Serverless", "Elastic Cloud", "Grafana Loki", "Datadog Logs", "Apache Solr"],
    icon: "search",
    stateful: true,
    params: [
      {
        key: "billing",
        label: "Billing",
        kind: "enum",
        default: "nodes",
        options: ["nodes", "serverless", "per_gb"],
        description: "nodes: data nodes billed per hour. serverless: capacity units (OCU) per hour. per_gb: SaaS billed per GB ingested and per million documents indexed.",
      },
      { key: "nodes", label: "Data nodes / indexing units", kind: "integer", default: 3, min: 1, description: "nodes: data nodes. serverless: indexing capacity units.", tunable: { min: 1, max: 60, step: 1 } },
      { key: "docsPerNode", label: "Indexing docs/s per node", kind: "rate", default: "8k/s", uncertainty: 0.5, description: "Documents/s one node indexes (1 KB docs, default mappings)." },
      { key: "replicas", label: "Replicas", kind: "integer", default: 1, min: 0, max: 5, description: "Replica shards. Each replica re-indexes documents and doubles storage." },
      { key: "searchUnits", label: "Search units", kind: "integer", default: 2, min: 0, description: "serverless: search capacity units billed alongside indexing." },
      { key: "maxIngestRate", label: "SaaS ingest ceiling", kind: "rate", default: "100k/s", description: "per_gb: events/s the service accepts." },
      { key: "refreshInterval", label: "Refresh interval", kind: "duration", default: "1s", description: "Time before indexed documents become searchable." },
      { key: "indexPricePerMillion", label: "Price per million indexed", kind: "number", default: 0, min: 0, description: "per_gb: USD per million documents indexed (retention tiers vary)." },
      unitPriceParam("per node-hour (nodes), per OCU-hour (serverless) or per GB ingested (per_gb)"),
      ...serverParams({ buffer: "30s", restart: "3m" }),
    ],
    failureModes: [
      fm("indexing-backpressure", "Indexing back-pressure", "Bulk requests rejected (429) when indexing threads are saturated", "Larger bulk requests, longer refresh interval, more data nodes"),
      fm("shard-explosion", "Too many shards", "Cluster state and heap pressure from thousands of small shards", "Rollover by size, index lifecycle policies"),
    ],
    priceKeys: ["aws.opensearch.r6g_large.hour", "aws.opensearch_serverless.ocu_hour", "search.saas.ingest.gb"],
    model: {
      instances: (p) => Math.max(1, num(p, "nodes", 3)),
      capacity: (p, env) => {
        const billing = str(p, "billing", "nodes");
        const sizeFactor = Math.max(1, env.avgRecordSize / 1024);
        if (billing === "per_gb") {
          const cap = num(p, "maxIngestRate", 100000);
          return { recordsPerSec: cap, servers: 64, serviceTime: 64 / cap, limitedBy: "service ingest quota" };
        }
        const n = env.instances ?? Math.max(1, num(p, "nodes", 3));
        const per = num(p, "docsPerNode", 8000) / sizeFactor / (1 + (billing === "nodes" ? Math.max(0, num(p, "replicas", 1)) : 0));
        return { recordsPerSec: n * per, servers: n * 4, serviceTime: 4 / per, perInstance: per, instances: n, limitedBy: `${n} ${billing === "serverless" ? "indexing unit(s)" : "data node(s)"}` };
      },
      latency: (p) => ({ mean: 0.02, cv: 0.6, batchWindow: num(p, "refreshInterval", 1) }),
      hourly: (p, s) => {
        const billing = str(p, "billing", "nodes");
        const override = num(p, "unitPrice", 0);
        if (billing === "per_gb") return 0;
        if (billing === "serverless") return (s.instances + Math.max(0, num(p, "searchUnits", 2))) * (override || priceOf("aws.opensearch_serverless.ocu_hour", s.prices));
        return s.instances * (override || priceOf("aws.opensearch.r6g_large.hour", s.prices));
      },
      usage: (p, u) => {
        if (str(p, "billing", "nodes") !== "per_gb") return 0;
        return (u.bytes / 1e9) * (num(p, "unitPrice", 0) || priceOf("search.saas.ingest.gb", u.prices)) + (u.records / 1e6) * num(p, "indexPricePerMillion", 0);
      },
    },
  }),
  defineType({
    type: "storage.vector",
    family: "storage",
    kind: "server",
    title: "Vector database",
    description:
      "Approximate-nearest-neighbour index for embeddings (RAG, semantic search, recommendations). Upserts are bounded by index build cost (HNSW inserts) and become queryable after an indexing delay.",
    examples: ["Pinecone", "Qdrant", "Weaviate", "Milvus / Zilliz", "pgvector", "Vertex AI Vector Search", "turbopuffer"],
    icon: "chart-scatter",
    stateful: true,
    params: [
      { key: "billing", label: "Billing", kind: "enum", default: "serverless", options: ["serverless", "nodes"], description: "serverless: pay per write unit and GB stored. nodes: pay per node-hour." },
      { key: "dimensions", label: "Dimensions", kind: "integer", default: 1536, min: 2, description: "Embedding dimensions (float32)." },
      { key: "metadataSize", label: "Metadata per vector", kind: "size", default: "500B", description: "Payload stored with each vector." },
      { key: "maxUpsertRate", label: "Serverless upsert ceiling", kind: "rate", default: "5k/s", description: "serverless: vectors/s accepted per index/namespace." },
      { key: "nodes", label: "Nodes / pods", kind: "integer", default: 2, min: 1, description: "nodes: index nodes.", tunable: { min: 1, max: 32, step: 1 } },
      { key: "upsertsPerNode", label: "Upserts/s per node", kind: "rate", default: "3k/s", uncertainty: 0.5, description: "nodes: vectors/s one node indexes at 768 dimensions (scales inversely with dimensions)." },
      { key: "indexDelay", label: "Indexing delay", kind: "duration", default: "2s", description: "Time before an upserted vector is returned by queries." },
      { key: "storedVectors", label: "Stored vectors", kind: "number", default: "10M", description: "Vectors in the index (storage cost, documentation)." },
      unitPriceParam("per million write units (serverless) or per node-hour (nodes)"),
      ...serverParams({ buffer: "30s" }),
    ],
    failureModes: [
      fm("reindex-storm", "Re-embedding storm", "A model change re-embeds the whole corpus and saturates upserts for hours", "Throttle backfills, dual-write to a new index, batch upserts"),
      fm("recall-drift", "Recall drift", "Index parameters tuned on small data lose recall at scale", "Benchmark recall@k at target size, tune ef/M"),
    ],
    priceKeys: ["pinecone.serverless.write_unit.per_million", "pinecone.serverless.storage.gb_month", "vector.node_hour"],
    model: {
      instances: (p) => (str(p, "billing", "serverless") === "nodes" ? Math.max(1, num(p, "nodes", 2)) : 1),
      capacity: (p, env) => {
        if (str(p, "billing", "serverless") !== "nodes") {
          const cap = num(p, "maxUpsertRate", 5000);
          return { recordsPerSec: cap, servers: 32, serviceTime: 32 / cap, limitedBy: "serverless upsert quota" };
        }
        const n = env.instances ?? Math.max(1, num(p, "nodes", 2));
        const per = num(p, "upsertsPerNode", 3000) * (768 / Math.max(64, num(p, "dimensions", 1536)));
        return { recordsPerSec: n * per, servers: n * 4, serviceTime: 4 / per, perInstance: per, instances: n, limitedBy: `${n} node(s)` };
      },
      latency: (p) => ({ mean: 0.015, cv: 0.6, batchWindow: num(p, "indexDelay", 2) }),
      hourly: (p, s) => {
        const vectorBytes = num(p, "dimensions", 1536) * 4 + num(p, "metadataSize", 500);
        if (str(p, "billing", "serverless") === "nodes") return s.instances * (num(p, "unitPrice", 0) || priceOf("vector.node_hour", s.prices));
        return ((num(p, "storedVectors", 1e7) * vectorBytes) / 1e9) * (priceOf("pinecone.serverless.storage.gb_month", s.prices) / 730);
      },
      usage: (p, u) => {
        if (str(p, "billing", "serverless") === "nodes" || u.records <= 0) return 0;
        const vectorBytes = num(p, "dimensions", 1536) * 4 + num(p, "metadataSize", 500);
        const units = u.records * Math.ceil(vectorBytes / 1024);
        return (units / 1e6) * (num(p, "unitPrice", 0) || priceOf("pinecone.serverless.write_unit.per_million", u.prices));
      },
    },
  }),
];
