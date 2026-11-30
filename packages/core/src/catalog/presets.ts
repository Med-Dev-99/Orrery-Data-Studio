/**
 * Product presets: named products (Amazon MSK, Confluent Cloud, DynamoDB, Pinecone...) mapped onto the
 * behaviour models of the base component types. A preset only changes defaults and prices; the physics comes
 * from the base type, so every product is simulated with the same engine and reviewed by the same rules.
 *
 * Vendor prices never appear as bare numbers here: params reference price-book keys (`R("key")`) and `prices`
 * remaps a base type's price key to a vendor key. Both resolve through `priceOf`, so spec-level overrides and
 * provenance work for presets exactly as for base types.
 */

import { SELFHOST_PRESETS } from "./presets-selfhost";

export type Cloud = "aws" | "gcp" | "azure" | "saas" | "self";

export const CLOUD_LABELS: Record<Cloud, string> = {
  aws: "AWS",
  gcp: "Google Cloud",
  azure: "Azure",
  saas: "SaaS",
  self: "Self-hosted",
};

/** A parameter value taken from the price book (times an optional factor) when the spec is resolved. */
export interface PriceRef {
  price: string;
  times?: number;
}

export type PresetParam = number | string | boolean | PriceRef;

export const CATEGORIES = [
  { id: "sources", label: "Sources" },
  { id: "ingestion", label: "Ingestion & CDC" },
  { id: "streaming", label: "Streaming & messaging" },
  { id: "stream_processing", label: "Stream processing" },
  { id: "compute", label: "Containers & serverless" },
  { id: "apps", label: "Apps & APIs" },
  { id: "ai", label: "AI & LLMs" },
  { id: "batch", label: "Batch & Spark" },
  { id: "transform", label: "Transformation" },
  { id: "lake", label: "Lake & object storage" },
  { id: "databases", label: "Operational databases" },
  { id: "cache", label: "Caches & in-memory" },
  { id: "nosql", label: "NoSQL & wide-column" },
  { id: "realtime_olap", label: "Real-time analytics" },
  { id: "search", label: "Search & logs" },
  { id: "vector", label: "Vector databases" },
  { id: "warehouses", label: "Warehouses" },
  { id: "query_engines", label: "Query engines" },
  { id: "orchestration", label: "Orchestration" },
  { id: "bi", label: "BI & analytics" },
  { id: "activation", label: "Activation & delivery" },
  { id: "quality", label: "Data quality & contracts" },
  { id: "privacy", label: "Privacy & security" },
  { id: "governance", label: "Catalog & observability" },
  { id: "hosting", label: "Servers & VPS" },
  { id: "platforms", label: "Deploy platforms" },
  { id: "networking", label: "Proxies, LBs & CDN" },
  { id: "observability", label: "Monitoring & uptime" },
  { id: "security", label: "Security & access" },
  { id: "backup", label: "Backup & DR" },
  { id: "devops", label: "Git, CI & automation" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];

/** Palette category of each base type (its generic entry). */
export const BASE_CATEGORY: Record<string, CategoryId> = {
  "source.events": "sources",
  "source.iot": "sources",
  "source.cdc": "sources",
  "source.saas_api": "sources",
  "source.files": "sources",
  "ingest.debezium": "ingestion",
  "ingest.elt": "ingestion",
  "ingest.firehose": "ingestion",
  "ingest.gateway": "ingestion",
  "ingest.router": "streaming",
  "stream.kafka": "streaming",
  "stream.kinesis": "streaming",
  "stream.pubsub": "streaming",
  "queue.sqs": "streaming",
  "compute.flink": "stream_processing",
  "compute.spark_streaming": "stream_processing",
  "compute.k8s_service": "compute",
  "compute.lambda": "compute",
  "compute.llm_enrichment": "ai",
  "batch.spark": "batch",
  "batch.python": "batch",
  "batch.dbt_model": "transform",
  "storage.s3": "lake",
  "storage.iceberg": "lake",
  "storage.warehouse_table": "warehouses",
  "storage.postgres": "databases",
  "storage.redis": "cache",
  "storage.nosql": "nosql",
  "storage.clickhouse": "realtime_olap",
  "storage.search": "search",
  "storage.vector": "vector",
  "warehouse.snowflake": "warehouses",
  "warehouse.bigquery": "warehouses",
  "warehouse.databricks_sql": "warehouses",
  "warehouse.query_engine": "query_engines",
  "orchestrator.airflow": "orchestration",
  "orchestrator.dagster": "orchestration",
  "serving.bi_dashboard": "bi",
  "serving.reverse_etl": "activation",
  "serving.alerts": "activation",
  "serving.app": "activation",
  "governance.pii_masking": "privacy",
  "governance.dq_check": "quality",
  "governance.catalog": "governance",
  "hosting.server": "hosting",
  "hosting.platform": "platforms",
  "network.proxy": "networking",
  "network.cdn": "networking",
  "ops.service": "observability",
  "ops.backup": "backup",
};

export interface Preset {
  /** Spec type reference, e.g. "aws.msk". */
  id: string;
  /** Base component type providing the behaviour model. */
  type: string;
  title: string;
  vendor: string;
  cloud: Cloud;
  category: CategoryId;
  /** Short monogram for the product tile (not a logo). */
  mark: string;
  /** Tile colour (hex). */
  color: string;
  description: string;
  /** Default params layered over the base type's defaults (spec params still win). */
  params?: Record<string, PresetParam>;
  /** Base price key → vendor price key (both in the price book). */
  prices?: Record<string, string>;
  /** How pricing is approximated, when the base model cannot express the vendor's price list exactly. */
  pricing?: string;
  keywords?: string[];
  /** The base type's Terraform generator produces this exact product. */
  terraform?: boolean;
}

const R = (price: string, times?: number): PriceRef => (times === undefined ? { price } : { price, times });

export function isPriceRef(v: unknown): v is PriceRef {
  return typeof v === "object" && v !== null && typeof (v as PriceRef).price === "string";
}

// Tile colours. AWS service colours follow the architecture-icon category palette.
const AWS = { analytics: "#8C4FFF", integration: "#E7157B", compute: "#ED7100", database: "#C925D1", storage: "#7AA116", ml: "#01A88D", security: "#DD344C", iot: "#3F8624", mgmt: "#E7157B" };
const GCP = { blue: "#4285F4", green: "#34A853", red: "#EA4335", yellow: "#FBBC04" };
const AZ = "#0078D4";
const SNOWFLAKE = "#29B5E8";
const DATABRICKS = "#FF3621";
const CONFLUENT = "#1F4AC6";
const ANTHROPIC = "#D97757";

type Entry = Omit<Preset, "category">;
const group = (category: CategoryId, entries: Entry[]): Preset[] => entries.map((e) => ({ ...e, category }));

const FARGATE_INCLUDED = { "aws.fargate.vcpu_hour": "included", "aws.fargate.gb_hour": "included" };

const CORE_PRESETS: Preset[] = [
  ...group("sources", [
    { id: "segment", type: "source.events", title: "Twilio Segment", vendor: "Twilio", cloud: "saas", mark: "SEG", color: "#52BD94", description: "Customer data platform collecting web and mobile events.", keywords: ["cdp", "analytics.js"] },
    { id: "rudderstack", type: "source.events", title: "RudderStack", vendor: "RudderStack", cloud: "saas", mark: "RS", color: "#3E39C9", description: "Warehouse-native event collection SDKs and pipelines.", keywords: ["cdp"] },
    { id: "snowplow", type: "source.events", title: "Snowplow", vendor: "Snowplow", cloud: "self", mark: "SP", color: "#6638B6", description: "Behavioural event tracking with schema-validated events.", params: { recordSize: "2KB" } },
    { id: "mparticle", type: "source.events", title: "mParticle", vendor: "Rokt", cloud: "saas", mark: "MP", color: "#2E6CF6", description: "Mobile-first customer data platform event stream." },
    { id: "app.clickstream", type: "source.events", title: "Web & mobile clickstream", vendor: "Custom", cloud: "self", mark: "CLK", color: "#64748B", description: "First-party SDK events from your own apps.", keywords: ["sdk", "tracking"] },
    { id: "aws.iot_core", type: "source.iot", title: "AWS IoT Core", vendor: "AWS", cloud: "aws", mark: "IoT", color: AWS.iot, description: "MQTT device gateway and rules engine.", keywords: ["mqtt", "devices"] },
    { id: "azure.iot_hub", type: "source.iot", title: "Azure IoT Hub", vendor: "Microsoft", cloud: "azure", mark: "IoT", color: AZ, description: "Device-to-cloud telemetry hub.", keywords: ["mqtt", "devices"] },
    { id: "emqx", type: "source.iot", title: "EMQX", vendor: "EMQ", cloud: "self", mark: "EMQ", color: "#00B173", description: "Scalable MQTT broker for connected devices.", keywords: ["mqtt"] },
    { id: "hivemq", type: "source.iot", title: "HiveMQ", vendor: "HiveMQ", cloud: "saas", mark: "HMQ", color: "#E8A400", description: "Enterprise MQTT platform.", keywords: ["mqtt"] },
    { id: "postgres.wal", type: "source.cdc", title: "PostgreSQL (logical replication)", vendor: "PostgreSQL", cloud: "self", mark: "PG", color: "#336791", description: "Row changes from the PostgreSQL WAL via a replication slot.", keywords: ["wal", "cdc"] },
    { id: "mysql.binlog", type: "source.cdc", title: "MySQL (binlog)", vendor: "Oracle", cloud: "self", mark: "MY", color: "#00758F", description: "Row changes from the MySQL binary log.", keywords: ["cdc", "mariadb"] },
    { id: "sqlserver.cdc", type: "source.cdc", title: "SQL Server (CDC tables)", vendor: "Microsoft", cloud: "self", mark: "SQL", color: "#CC2927", description: "Change tables populated by SQL Server CDC.", keywords: ["mssql"] },
    { id: "oracle.logminer", type: "source.cdc", title: "Oracle Database (LogMiner)", vendor: "Oracle", cloud: "self", mark: "ORA", color: "#C74634", description: "Redo-log changes read through LogMiner or XStream." },
    { id: "mongodb.change_streams", type: "source.cdc", title: "MongoDB change streams", vendor: "MongoDB", cloud: "saas", mark: "MDB", color: "#00684A", description: "Document changes from the oplog via change streams.", params: { recordSize: "1.5KB" } },
    { id: "dynamodb.streams", type: "source.cdc", title: "DynamoDB Streams", vendor: "AWS", cloud: "aws", mark: "DDB", color: AWS.database, description: "Item-level change records kept for 24 hours.", params: { walRetention: "24h" } },
    { id: "salesforce", type: "source.saas_api", title: "Salesforce", vendor: "Salesforce", cloud: "saas", mark: "SF", color: "#00A1E0", description: "CRM objects extracted through the REST and Bulk APIs.", keywords: ["crm"] },
    { id: "hubspot", type: "source.saas_api", title: "HubSpot", vendor: "HubSpot", cloud: "saas", mark: "HS", color: "#FF7A59", description: "Marketing and CRM objects.", keywords: ["crm", "marketing"] },
    { id: "stripe", type: "source.saas_api", title: "Stripe", vendor: "Stripe", cloud: "saas", mark: "STR", color: "#635BFF", description: "Payments, invoices and subscription events.", keywords: ["payments", "billing"], params: { changesPerDay: "500k" } },
    { id: "zendesk", type: "source.saas_api", title: "Zendesk", vendor: "Zendesk", cloud: "saas", mark: "ZD", color: "#03363D", description: "Support tickets and user records.", params: { changesPerDay: "200k" } },
    { id: "shopify", type: "source.saas_api", title: "Shopify", vendor: "Shopify", cloud: "saas", mark: "SHP", color: "#5E8E3E", description: "Orders, products and customers from the Admin API.", keywords: ["ecommerce"] },
    { id: "google_ads", type: "source.saas_api", title: "Google Ads", vendor: "Google", cloud: "saas", mark: "ADS", color: GCP.blue, description: "Campaign performance reports.", params: { changesPerDay: "100k", profile: "constant" } },
    { id: "netsuite", type: "source.saas_api", title: "NetSuite", vendor: "Oracle", cloud: "saas", mark: "NS", color: "#1F4E79", description: "ERP records (SuiteTalk / SuiteQL).", keywords: ["erp", "finance"], params: { changesPerDay: "300k" } },
    { id: "sftp", type: "source.files", title: "SFTP drop", vendor: "Partner", cloud: "self", mark: "FTP", color: "#64748B", description: "Partner files delivered on a schedule.", keywords: ["csv", "partner"] },
    { id: "s3.landing", type: "source.files", title: "S3 landing zone", vendor: "AWS", cloud: "aws", mark: "S3", color: AWS.storage, description: "Batch exports dropped into a landing bucket.", keywords: ["parquet", "csv"] },
  ]),

  ...group("ingestion", [
    { id: "fivetran", type: "ingest.elt", title: "Fivetran", vendor: "Fivetran", cloud: "saas", mark: "FT", color: "#0073FF", description: "Managed ELT connectors billed per monthly active row.", params: { vendor: "managed" }, keywords: ["elt", "connectors", "mar"] },
    { id: "airbyte.cloud", type: "ingest.elt", title: "Airbyte Cloud", vendor: "Airbyte", cloud: "saas", mark: "AB", color: "#615EFF", description: "Managed connectors billed per row synced.", params: { vendor: "per_row" }, keywords: ["elt"] },
    { id: "airbyte.oss", type: "ingest.elt", title: "Airbyte (self-hosted)", vendor: "Airbyte", cloud: "self", mark: "AB", color: "#615EFF", description: "Open-source connectors on your own workers.", params: { vendor: "self_hosted" }, keywords: ["elt"] },
    { id: "stitch", type: "ingest.elt", title: "Stitch", vendor: "Qlik", cloud: "saas", mark: "STI", color: "#E0B800", description: "Row-priced managed ELT (Singer taps).", params: { vendor: "per_row" }, pricing: "Priced with the generic per-row ELT rate; plans are row bundles." },
    { id: "dlt", type: "ingest.elt", title: "dlt (data load tool)", vendor: "dltHub", cloud: "self", mark: "dlt", color: "#59C1D5", description: "Python library for declarative loading.", params: { vendor: "self_hosted", setup: "20s" }, keywords: ["python"] },
    { id: "meltano", type: "ingest.elt", title: "Meltano", vendor: "Meltano", cloud: "self", mark: "MEL", color: "#311772", description: "Singer-based open-source ELT.", params: { vendor: "self_hosted" } },
    { id: "azure.data_factory_copy", type: "ingest.elt", title: "Azure Data Factory (copy)", vendor: "Microsoft", cloud: "azure", mark: "ADF", color: AZ, description: "Copy activities on integration runtimes.", params: { vendor: "self_hosted", setup: "60s" }, pricing: "DIU-hours and activity runs approximated as worker compute." },
    { id: "aws.appflow", type: "ingest.elt", title: "Amazon AppFlow", vendor: "AWS", cloud: "aws", mark: "AF", color: AWS.integration, description: "Managed SaaS-to-AWS flows.", params: { vendor: "per_row" }, pricing: "Per-flow-run and per-GB fees approximated with the per-row ELT rate." },
    { id: "debezium", type: "ingest.debezium", title: "Debezium", vendor: "Red Hat", cloud: "self", mark: "DBZ", color: "#4F9F2B", description: "Log-based CDC connectors on Kafka Connect.", keywords: ["cdc", "kafka connect"] },
    { id: "kafka_connect", type: "ingest.debezium", title: "Kafka Connect", vendor: "Apache", cloud: "self", mark: "KC", color: "#3B3B3B", description: "Distributed connector workers (sources and sinks)." },
    { id: "confluent.connectors", type: "ingest.debezium", title: "Confluent managed connectors", vendor: "Confluent", cloud: "saas", mark: "CC", color: CONFLUENT, description: "Fully managed Kafka Connect connectors.", params: { pricePerGb: R("confluent.ingress.gb") }, prices: FARGATE_INCLUDED, pricing: "Task-hours not modelled; throughput priced per GB." },
    { id: "aws.dms", type: "ingest.debezium", title: "AWS Database Migration Service", vendor: "AWS", cloud: "aws", mark: "DMS", color: AWS.database, description: "Managed full load + CDC replication tasks.", params: { throughputPerTask: "4k/s", latency: "1s" }, pricing: "Replication instances approximated as container tasks." },
    { id: "gcp.datastream", type: "ingest.debezium", title: "Datastream", vendor: "Google Cloud", cloud: "gcp", mark: "DS", color: GCP.blue, description: "Serverless CDC into BigQuery and Cloud Storage.", params: { throughputPerTask: "5k/s", latency: "2s", pricePerGb: R("gcp.datastream.gb") }, prices: FARGATE_INCLUDED },
    { id: "estuary", type: "ingest.debezium", title: "Estuary Flow", vendor: "Estuary", cloud: "saas", mark: "EST", color: "#5072EB", description: "Real-time CDC and streaming ELT.", pricing: "Priced as connector tasks; vendor bills per GB moved." },
    { id: "aws.firehose", type: "ingest.firehose", title: "Amazon Data Firehose", vendor: "AWS", cloud: "aws", mark: "FH", color: AWS.analytics, description: "Buffered delivery to S3, Redshift, Snowflake and Iceberg.", terraform: true, keywords: ["kinesis firehose"] },
    { id: "snowpipe_streaming", type: "ingest.firehose", title: "Snowpipe Streaming", vendor: "Snowflake", cloud: "saas", mark: "SPS", color: SNOWFLAKE, description: "Row-level streaming ingestion into Snowflake tables.", params: { bufferInterval: "1s", throughputQuota: "50MB/s" }, prices: { "aws.firehose.gb": "included" }, pricing: "Serverless ingest credits not modelled." },
    { id: "kafka_connect.s3_sink", type: "ingest.firehose", title: "Kafka Connect S3 sink", vendor: "Confluent", cloud: "self", mark: "S3K", color: "#3B3B3B", description: "Flushes topic partitions to object storage by size or time.", params: { bufferInterval: "10m", bufferSize: "128MB", throughputQuota: "100MB/s" }, prices: { "aws.firehose.gb": "included" } },
    { id: "aws.api_gateway", type: "ingest.gateway", title: "Amazon API Gateway (HTTP)", vendor: "AWS", cloud: "aws", mark: "API", color: AWS.integration, description: "Managed HTTP ingestion endpoint.", terraform: true },
    { id: "azure.apim", type: "ingest.gateway", title: "Azure API Management", vendor: "Microsoft", cloud: "azure", mark: "APIM", color: AZ, description: "API gateway with throttling policies.", pricing: "Unit-based tiers approximated per request." },
    { id: "kong", type: "ingest.gateway", title: "Kong Gateway", vendor: "Kong", cloud: "self", mark: "KG", color: "#003459", description: "Open-source API gateway.", params: { throttleRate: "50k/s", latency: "5ms" }, prices: { "aws.apigw.http.per_million": "included" } },
    { id: "nginx", type: "ingest.gateway", title: "NGINX collector", vendor: "F5", cloud: "self", mark: "NGX", color: "#009639", description: "Reverse proxy in front of a collector fleet.", params: { throttleRate: "100k/s", latency: "3ms" }, prices: { "aws.apigw.http.per_million": "included" } },
    { id: "snowplow.collector", type: "ingest.gateway", title: "Snowplow collector", vendor: "Snowplow", cloud: "self", mark: "SPC", color: "#6638B6", description: "Stateless HTTP collector writing to a stream.", params: { throttleRate: "30k/s", latency: "10ms" }, prices: { "aws.apigw.http.per_million": "included" } },
  ]),

  ...group("streaming", [
    { id: "aws.msk", type: "stream.kafka", title: "Amazon MSK", vendor: "AWS", cloud: "aws", mark: "MSK", color: AWS.analytics, description: "Managed Apache Kafka brokers.", terraform: true, keywords: ["kafka"] },
    { id: "aws.msk_serverless", type: "stream.kafka", title: "Amazon MSK Serverless", vendor: "AWS", cloud: "aws", mark: "MSK", color: AWS.analytics, description: "Kafka without broker management (200 MB/s in per cluster).", params: { brokers: 3, brokerThroughput: "66MB/s", brokerHourly: R("aws.msk.serverless.cluster_hour", 1 / 3), pricePerGb: R("aws.msk.serverless.gb_in") }, pricing: "Cluster-hour spread over 3 virtual brokers; partition-hours ($0.0015 each) not modelled.", keywords: ["kafka"] },
    { id: "confluent.standard", type: "stream.kafka", title: "Confluent Cloud Standard", vendor: "Confluent", cloud: "saas", mark: "CC", color: CONFLUENT, description: "Elastic Kafka billed in eCKUs plus data in.", params: { brokers: 2, brokerThroughput: "25MB/s", brokerHourly: R("confluent.standard.ecku_hour"), pricePerGb: R("confluent.ingress.gb") }, prices: { "aws.msk.storage.gb_month": "confluent.storage.gb_month_replicated" }, pricing: "eCKUs modelled as brokers; egress not modelled.", keywords: ["kafka"] },
    { id: "confluent.enterprise", type: "stream.kafka", title: "Confluent Cloud Enterprise", vendor: "Confluent", cloud: "saas", mark: "CC", color: CONFLUENT, description: "Private-networked elastic Kafka.", params: { brokers: 2, brokerThroughput: "60MB/s", brokerHourly: R("confluent.enterprise.ecku_hour"), pricePerGb: R("confluent.ingress.gb") }, prices: { "aws.msk.storage.gb_month": "confluent.storage.gb_month_replicated" }, pricing: "eCKUs modelled as brokers; egress not modelled.", keywords: ["kafka"] },
    { id: "confluent.dedicated", type: "stream.kafka", title: "Confluent Cloud Dedicated", vendor: "Confluent", cloud: "saas", mark: "CC", color: CONFLUENT, description: "Single-tenant Kafka billed per CKU.", params: { brokers: 2, brokerThroughput: "60MB/s", brokerHourly: R("confluent.dedicated.cku_hour"), pricePerGb: R("confluent.ingress.gb") }, prices: { "aws.msk.storage.gb_month": "confluent.storage.gb_month_replicated" }, pricing: "CKUs modelled as brokers; egress not modelled.", keywords: ["kafka"] },
    { id: "apache.kafka", type: "stream.kafka", title: "Apache Kafka (self-managed)", vendor: "Apache", cloud: "self", mark: "KFK", color: "#3B3B3B", description: "Kafka on your own instances (KRaft).", params: { brokerThroughput: "60MB/s", brokerHourly: R("aws.ec2.m5_xlarge.hour") }, prices: { "aws.msk.storage.gb_month": "aws.ebs.gp3.gb_month" }, keywords: ["kafka", "kraft"] },
    { id: "strimzi", type: "stream.kafka", title: "Strimzi (Kafka on Kubernetes)", vendor: "CNCF", cloud: "self", mark: "STZ", color: "#326CE5", description: "Kafka operated by the Strimzi operator.", params: { brokerThroughput: "50MB/s", brokerHourly: R("aws.ec2.m5_xlarge.hour") }, prices: { "aws.msk.storage.gb_month": "aws.ebs.gp3.gb_month" } },
    { id: "redpanda.cloud", type: "stream.kafka", title: "Redpanda Cloud", vendor: "Redpanda", cloud: "saas", mark: "RP", color: "#E2401B", description: "Kafka-compatible streaming, thread-per-core engine.", params: { brokerThroughput: "100MB/s", produceLatency: "4ms" }, pricing: "Priced as MSK-class brokers; set brokerHourly from your plan.", keywords: ["kafka"] },
    { id: "redpanda.self_hosted", type: "stream.kafka", title: "Redpanda (self-hosted)", vendor: "Redpanda", cloud: "self", mark: "RP", color: "#E2401B", description: "Redpanda brokers on NVMe instances.", params: { brokerThroughput: "100MB/s", produceLatency: "4ms", brokerHourly: R("aws.ec2.i4i_xlarge.hour") }, prices: { "aws.msk.storage.gb_month": "included" }, pricing: "Local NVMe storage is included in the instance price.", keywords: ["kafka"] },
    { id: "warpstream", type: "stream.kafka", title: "WarpStream", vendor: "Confluent", cloud: "saas", mark: "WS", color: "#C58B00", description: "Diskless Kafka: stateless agents writing to object storage (higher produce latency).", params: { brokerThroughput: "100MB/s", produceLatency: "400ms", brokerHourly: R("aws.ec2.m5_xlarge.hour"), pricePerGb: R("warpstream.gib_written") }, prices: { "aws.msk.storage.gb_month": "warpstream.storage.gb_month_replicated" }, pricing: "Agents priced as EC2 instances in your account, plus per-GiB control plane fee and S3 storage.", keywords: ["kafka", "diskless"] },
    { id: "aiven.kafka", type: "stream.kafka", title: "Aiven for Apache Kafka", vendor: "Aiven", cloud: "saas", mark: "AIV", color: "#FF5200", description: "Managed Kafka plans on any cloud.", pricing: "Plans priced as MSK-class brokers; set brokerHourly from your plan.", keywords: ["kafka"] },
    { id: "gcp.managed_kafka", type: "stream.kafka", title: "Google Cloud Managed Service for Apache Kafka", vendor: "Google Cloud", cloud: "gcp", mark: "MK", color: GCP.blue, description: "Managed Kafka clusters sized in vCPU and memory.", pricing: "Priced as MSK-class brokers.", keywords: ["kafka"] },
    { id: "azure.event_hubs", type: "stream.kinesis", title: "Azure Event Hubs (Standard)", vendor: "Microsoft", cloud: "azure", mark: "EH", color: AZ, description: "Partitioned event ingestion with a Kafka endpoint; capacity in throughput units.", params: { shards: 4, retention: "1d" }, prices: { "aws.kinesis.shard_hour": "azure.eventhubs.standard.tu_hour", "aws.kinesis.put_unit.per_million": "azure.eventhubs.standard.per_million", "aws.kinesis.extended_retention.shard_hour": "included" }, pricing: "Throughput units modelled as shards (1 MB/s or 1,000 events/s in each).", keywords: ["kafka", "event hubs"] },
    { id: "aws.kinesis", type: "stream.kinesis", title: "Amazon Kinesis Data Streams", vendor: "AWS", cloud: "aws", mark: "KDS", color: AWS.analytics, description: "Provisioned shards: 1 MB/s in, 2 MB/s out each.", terraform: true },
    { id: "aws.kinesis_on_demand", type: "stream.kinesis", title: "Kinesis Data Streams (on-demand)", vendor: "AWS", cloud: "aws", mark: "KDS", color: AWS.analytics, description: "Auto-scaled shards billed per GB in and out.", params: { mode: "on_demand" }, terraform: true },
    { id: "gcp.pubsub", type: "stream.pubsub", title: "Google Cloud Pub/Sub", vendor: "Google Cloud", cloud: "gcp", mark: "PS", color: GCP.blue, description: "Global serverless messaging billed per TiB.", terraform: true },
    { id: "aws.sqs", type: "queue.sqs", title: "Amazon SQS (standard)", vendor: "AWS", cloud: "aws", mark: "SQS", color: AWS.integration, description: "At-least-once managed queue.", terraform: true },
    { id: "aws.sqs_fifo", type: "queue.sqs", title: "Amazon SQS (FIFO)", vendor: "AWS", cloud: "aws", mark: "SQS", color: AWS.integration, description: "Ordered, exactly-once processing per message group.", params: { fifo: true }, terraform: true },
    { id: "azure.service_bus", type: "queue.sqs", title: "Azure Service Bus", vendor: "Microsoft", cloud: "azure", mark: "SB", color: AZ, description: "Enterprise queues and topics.", prices: { "aws.sqs.per_million": "azure.servicebus.standard.per_million" } },
    { id: "rabbitmq", type: "queue.sqs", title: "RabbitMQ", vendor: "Broadcom", cloud: "self", mark: "RMQ", color: "#FF6600", description: "AMQP broker with quorum queues.", prices: { "aws.sqs.per_million": "self_hosted.queue.per_million" } },
    { id: "activemq", type: "queue.sqs", title: "Apache ActiveMQ", vendor: "Apache", cloud: "self", mark: "AMQ", color: "#B21E5B", description: "JMS message broker.", prices: { "aws.sqs.per_million": "self_hosted.queue.per_million" } },
    { id: "nats.jetstream", type: "stream.kafka", title: "NATS JetStream", vendor: "Synadia", cloud: "self", mark: "NATS", color: "#27AAE1", description: "Lightweight persistent streams.", params: { brokerThroughput: "80MB/s", produceLatency: "2ms", brokerHourly: R("aws.ec2.m5_xlarge.hour") }, prices: { "aws.msk.storage.gb_month": "aws.ebs.gp3.gb_month" } },
    { id: "apache.pulsar", type: "stream.kafka", title: "Apache Pulsar", vendor: "Apache", cloud: "self", mark: "PUL", color: "#188FFF", description: "Segmented streams with tiered storage (BookKeeper).", params: { brokerThroughput: "60MB/s", produceLatency: "5ms", brokerHourly: R("aws.ec2.m5_xlarge.hour") }, prices: { "aws.msk.storage.gb_month": "aws.ebs.gp3.gb_month" } },
    { id: "aws.eventbridge", type: "ingest.router", title: "Amazon EventBridge", vendor: "AWS", cloud: "aws", mark: "EB", color: AWS.integration, description: "Serverless event bus with rule-based routing.", params: { billing: "per_event" } },
    { id: "aws.sns", type: "ingest.router", title: "Amazon SNS", vendor: "AWS", cloud: "aws", mark: "SNS", color: AWS.integration, description: "Pub/sub fan-out to queues, functions and HTTP.", params: { billing: "per_event", maxRate: "30k/s", latency: "50ms" }, prices: { "aws.eventbridge.per_million": "aws.sns.per_million" } },
    { id: "azure.event_grid", type: "ingest.router", title: "Azure Event Grid", vendor: "Microsoft", cloud: "azure", mark: "EG", color: AZ, description: "Event routing between Azure services.", params: { billing: "per_event" }, prices: { "aws.eventbridge.per_million": "azure.eventgrid.per_million" } },
    { id: "redpanda.connect", type: "ingest.router", title: "Redpanda Connect", vendor: "Redpanda", cloud: "self", mark: "RPC", color: "#E2401B", description: "Declarative stream processor (formerly Benthos).", params: { billing: "replicas", throughputPerReplica: "30k/s", latency: "2ms" }, keywords: ["benthos"] },
    { id: "vector", type: "ingest.router", title: "Vector", vendor: "Datadog", cloud: "self", mark: "VEC", color: "#14A8B8", description: "High-throughput observability data pipeline.", params: { billing: "replicas", throughputPerReplica: "60k/s", latency: "2ms" } },
    { id: "fluent_bit", type: "ingest.router", title: "Fluent Bit", vendor: "CNCF", cloud: "self", mark: "FB", color: "#49BDA5", description: "Lightweight log and metrics forwarder.", params: { billing: "replicas", throughputPerReplica: "50k/s", latency: "2ms", cpu: 0.5, memory: 1 } },
    { id: "logstash", type: "ingest.router", title: "Logstash", vendor: "Elastic", cloud: "self", mark: "LS", color: "#00A9A5", description: "Pipeline with grok filters and many outputs.", params: { billing: "replicas", throughputPerReplica: "8k/s", latency: "10ms", cpu: 2, memory: 4 } },
    { id: "apache.nifi", type: "ingest.router", title: "Apache NiFi", vendor: "Apache", cloud: "self", mark: "NIFI", color: "#728E9B", description: "Flow-based routing and mediation.", params: { billing: "replicas", throughputPerReplica: "10k/s", latency: "20ms", cpu: 4, memory: 8 } },
  ]),

  ...group("stream_processing", [
    { id: "aws.managed_flink", type: "compute.flink", title: "Amazon Managed Service for Apache Flink", vendor: "AWS", cloud: "aws", mark: "MSF", color: AWS.analytics, description: "Managed Flink billed per KPU.", params: { platform: "managed" }, terraform: true, keywords: ["kinesis analytics"] },
    { id: "apache.flink", type: "compute.flink", title: "Apache Flink (Kubernetes)", vendor: "Apache", cloud: "self", mark: "FLK", color: "#E6526F", description: "Flink on the Kubernetes operator.", params: { platform: "self_hosted" } },
    { id: "confluent.flink", type: "compute.flink", title: "Confluent Cloud for Apache Flink", vendor: "Confluent", cloud: "saas", mark: "CF", color: CONFLUENT, description: "Serverless Flink SQL billed in CFUs.", params: { platform: "managed" }, prices: { "aws.flink.kpu_hour": "confluent.flink.cfu_hour" }, pricing: "One CFU per parallel slot." },
    { id: "gcp.dataflow", type: "compute.flink", title: "Google Cloud Dataflow (streaming)", vendor: "Google Cloud", cloud: "gcp", mark: "DF", color: GCP.blue, description: "Managed Apache Beam with autoscaling workers.", params: { platform: "managed", autoscale: true, checkpointInterval: "10s" }, prices: { "aws.flink.kpu_hour": "gcp.dataflow.slot_hour" }, pricing: "Worker vCPU and memory per slot; Streaming Engine fees not modelled.", keywords: ["beam"] },
    { id: "azure.stream_analytics", type: "compute.flink", title: "Azure Stream Analytics", vendor: "Microsoft", cloud: "azure", mark: "ASA", color: AZ, description: "SQL stream processing billed in streaming units.", params: { platform: "managed", throughputPerSlot: "1k/s" }, prices: { "aws.flink.kpu_hour": "azure.stream_analytics.su_hour" } },
    { id: "kafka_streams", type: "compute.flink", title: "Kafka Streams", vendor: "Apache", cloud: "self", mark: "KS", color: "#3B3B3B", description: "Stream processing library embedded in your services.", params: { platform: "self_hosted", checkpointInterval: "30s", processingLatency: "20ms" } },
    { id: "materialize", type: "compute.flink", title: "Materialize", vendor: "Materialize", cloud: "saas", mark: "MZ", color: "#7F4EFF", description: "Incrementally maintained SQL views.", params: { platform: "managed", processingLatency: "50ms" }, pricing: "Cluster credits approximated with Flink KPU pricing." },
    { id: "risingwave", type: "compute.flink", title: "RisingWave", vendor: "RisingWave Labs", cloud: "saas", mark: "RW", color: "#1E6BFF", description: "Postgres-compatible streaming database.", params: { platform: "managed" }, pricing: "Approximated with Flink KPU pricing." },
    { id: "ververica", type: "compute.flink", title: "Ververica Platform", vendor: "Ververica", cloud: "saas", mark: "VVP", color: "#1F2B5C", description: "Enterprise Flink from the original creators.", params: { platform: "managed" }, pricing: "Approximated with Flink KPU pricing." },
    { id: "databricks.structured_streaming", type: "compute.spark_streaming", title: "Databricks Structured Streaming", vendor: "Databricks", cloud: "saas", mark: "DBX", color: DATABRICKS, description: "Micro-batch streaming on Databricks jobs compute.", params: { pricePerExecutorHour: R("databricks.jobs.m5_xlarge.hour") } },
    { id: "aws.emr_streaming", type: "compute.spark_streaming", title: "Spark Streaming on Amazon EMR", vendor: "AWS", cloud: "aws", mark: "EMR", color: AWS.analytics, description: "Long-running Structured Streaming on EMR.", params: { pricePerExecutorHour: R("aws.ec2.m5_xlarge.hour") } },
    { id: "aws.glue_streaming", type: "compute.spark_streaming", title: "AWS Glue Streaming", vendor: "AWS", cloud: "aws", mark: "GLU", color: AWS.analytics, description: "Serverless Spark streaming billed per DPU.", params: { pricePerExecutorHour: R("aws.glue.dpu_hour"), triggerInterval: "60s" } },
    { id: "apache.spark_streaming", type: "compute.spark_streaming", title: "Spark Structured Streaming (self-managed)", vendor: "Apache", cloud: "self", mark: "SSS", color: "#E25A1C", description: "Spark streaming on your own cluster.", params: { pricePerExecutorHour: R("aws.ec2.m5_xlarge.hour") } },
  ]),

  ...group("compute", [
    { id: "aws.lambda", type: "compute.lambda", title: "AWS Lambda", vendor: "AWS", cloud: "aws", mark: "λ", color: AWS.compute, description: "Functions with event source mappings.", terraform: true, keywords: ["serverless", "functions"] },
    { id: "aws.lambda_arm", type: "compute.lambda", title: "AWS Lambda (Graviton)", vendor: "AWS", cloud: "aws", mark: "λ", color: AWS.compute, description: "Arm functions, ~20% cheaper per GB-second.", prices: { "aws.lambda.gb_second": "aws.lambda.arm.gb_second" }, terraform: true, keywords: ["serverless", "arm"] },
    { id: "gcp.cloud_run_functions", type: "compute.lambda", title: "Cloud Run functions", vendor: "Google Cloud", cloud: "gcp", mark: "CRF", color: GCP.blue, description: "Event-driven functions (formerly Cloud Functions).", params: { coldStart: "600ms" }, prices: { "aws.lambda.per_million": "gcp.functions.per_million", "aws.lambda.gb_second": "gcp.functions.gb_second" }, keywords: ["serverless", "cloud functions"] },
    { id: "azure.functions", type: "compute.lambda", title: "Azure Functions", vendor: "Microsoft", cloud: "azure", mark: "FN", color: AZ, description: "Consumption-plan functions.", params: { coldStart: "1s", concurrencyLimit: 200 }, prices: { "aws.lambda.per_million": "azure.functions.per_million", "aws.lambda.gb_second": "azure.functions.gb_second" }, keywords: ["serverless"] },
    { id: "cloudflare.workers", type: "compute.lambda", title: "Cloudflare Workers", vendor: "Cloudflare", cloud: "saas", mark: "CFW", color: "#F38020", description: "V8 isolates at the edge (no cold starts to speak of).", params: { memory: "128MB", coldStart: "5ms", duration: "20ms" }, prices: { "aws.lambda.per_million": "cloudflare.workers.per_million", "aws.lambda.gb_second": "cloudflare.workers.gb_second_equiv" }, keywords: ["edge", "serverless"] },
    { id: "aws.ecs_fargate", type: "compute.k8s_service", title: "Amazon ECS on Fargate", vendor: "AWS", cloud: "aws", mark: "ECS", color: AWS.compute, description: "Serverless containers with service auto scaling.", params: { podStartup: "60s" } },
    { id: "aws.eks", type: "compute.k8s_service", title: "Amazon EKS", vendor: "AWS", cloud: "aws", mark: "EKS", color: AWS.compute, description: "Managed Kubernetes deployments with HPA.", pricing: "Pods priced at Fargate vCPU/GB rates; node-based clusters are usually cheaper at high utilisation." },
    { id: "gcp.gke_autopilot", type: "compute.k8s_service", title: "GKE Autopilot", vendor: "Google Cloud", cloud: "gcp", mark: "GKE", color: GCP.blue, description: "Kubernetes billed per pod resource request.", prices: { "aws.fargate.vcpu_hour": "gcp.gke_autopilot.vcpu_hour", "aws.fargate.gb_hour": "gcp.gke_autopilot.gib_hour" } },
    { id: "gcp.cloud_run", type: "compute.k8s_service", title: "Cloud Run", vendor: "Google Cloud", cloud: "gcp", mark: "RUN", color: GCP.blue, description: "Request-driven containers that scale to zero.", params: { concurrencyPerReplica: 80, podStartup: "5s", minReplicas: 1, maxReplicas: 100 }, prices: { "aws.fargate.vcpu_hour": "gcp.cloudrun.vcpu_hour", "aws.fargate.gb_hour": "gcp.cloudrun.gib_hour" } },
    { id: "azure.aks", type: "compute.k8s_service", title: "Azure Kubernetes Service", vendor: "Microsoft", cloud: "azure", mark: "AKS", color: AZ, description: "Managed Kubernetes.", pricing: "Pods priced at Fargate-equivalent vCPU/GB rates." },
    { id: "azure.container_apps", type: "compute.k8s_service", title: "Azure Container Apps", vendor: "Microsoft", cloud: "azure", mark: "ACA", color: AZ, description: "Serverless containers with KEDA scaling.", params: { podStartup: "10s", minReplicas: 1 }, prices: { "aws.fargate.vcpu_hour": "azure.containerapps.vcpu_hour", "aws.fargate.gb_hour": "azure.containerapps.gib_hour" } },
    { id: "kubernetes", type: "compute.k8s_service", title: "Kubernetes Deployment", vendor: "CNCF", cloud: "self", mark: "K8S", color: "#326CE5", description: "Deployment + HorizontalPodAutoscaler on your cluster.", keywords: ["k8s", "hpa"] },
    { id: "kafka.consumer_group", type: "compute.k8s_service", title: "Kafka consumer service", vendor: "Custom", cloud: "self", mark: "CG", color: "#3B3B3B", description: "Your consumer group: parallelism capped by partitions.", params: { concurrencyPerReplica: 1, serviceTime: "2ms" } },
  ]),

  ...group("ai", [
    { id: "anthropic.claude_opus_5_5", type: "compute.llm_enrichment", title: "Claude Opus 5.5", vendor: "Anthropic", cloud: "saas", mark: "Op", color: ANTHROPIC, description: "Most capable Claude for complex extraction and agentic work.", params: { priceInput: R("anthropic.claude_opus_5_5.input"), priceOutput: R("anthropic.claude_opus_5_5.output"), latency: "4s" }, keywords: ["llm", "claude", "anthropic"] },
    { id: "anthropic.claude_sonnet_5_5", type: "compute.llm_enrichment", title: "Claude Sonnet 5.5", vendor: "Anthropic", cloud: "saas", mark: "So", color: ANTHROPIC, description: "Balanced Claude for enrichment at scale.", params: { priceInput: R("anthropic.claude_sonnet_5_5.input"), priceOutput: R("anthropic.claude_sonnet_5_5.output"), latency: "2s" }, keywords: ["llm", "claude", "anthropic"] },
    { id: "anthropic.claude_haiku_5_5", type: "compute.llm_enrichment", title: "Claude Haiku 5.5", vendor: "Anthropic", cloud: "saas", mark: "Ha", color: ANTHROPIC, description: "Fast, low-cost Claude for classification and routing.", params: { priceInput: R("anthropic.claude_haiku_5_5.input"), priceOutput: R("anthropic.claude_haiku_5_5.output"), latency: "600ms" }, keywords: ["llm", "claude", "anthropic", "classification"] },
    { id: "anthropic.claude_fable_5_2", type: "compute.llm_enrichment", title: "Claude Fable 5.2", vendor: "Anthropic", cloud: "saas", mark: "Fa", color: ANTHROPIC, description: "Frontier Claude for the hardest reasoning tasks.", params: { priceInput: R("anthropic.claude_fable_5_2.input"), priceOutput: R("anthropic.claude_fable_5_2.output"), latency: "6s" }, keywords: ["llm", "claude", "anthropic"] },
    { id: "aws.bedrock_claude", type: "compute.llm_enrichment", title: "Claude on Amazon Bedrock", vendor: "AWS", cloud: "aws", mark: "BR", color: AWS.ml, description: "Claude Sonnet 5.5 through Bedrock in your AWS account.", params: { priceInput: R("anthropic.claude_sonnet_5_5.input"), priceOutput: R("anthropic.claude_sonnet_5_5.output"), latency: "2s", dpa: true }, pricing: "Anthropic list prices; regional endpoints can differ.", keywords: ["llm", "claude"] },
    { id: "gcp.vertex_claude", type: "compute.llm_enrichment", title: "Claude on Vertex AI", vendor: "Google Cloud", cloud: "gcp", mark: "VX", color: GCP.blue, description: "Claude Sonnet 5.5 through Vertex AI.", params: { priceInput: R("anthropic.claude_sonnet_5_5.input"), priceOutput: R("anthropic.claude_sonnet_5_5.output"), latency: "2s", dpa: true }, pricing: "Anthropic list prices; regional endpoints can differ.", keywords: ["llm", "claude"] },
    { id: "azure.foundry_claude", type: "compute.llm_enrichment", title: "Claude in Microsoft Foundry", vendor: "Microsoft", cloud: "azure", mark: "MF", color: AZ, description: "Claude Sonnet 5.5 through Microsoft Foundry.", params: { priceInput: R("anthropic.claude_sonnet_5_5.input"), priceOutput: R("anthropic.claude_sonnet_5_5.output"), latency: "2s", dpa: true }, pricing: "Anthropic list prices; check your Azure agreement.", keywords: ["llm", "claude"] },
    { id: "vllm", type: "compute.llm_enrichment", title: "vLLM (self-hosted)", vendor: "vLLM", cloud: "self", mark: "vLM", color: "#30A2FF", description: "Open-weights model served on your GPUs.", params: { priceInput: R("selfhosted.llm.input.per_mtok"), priceOutput: R("selfhosted.llm.output.per_mtok"), dpa: true, latency: "1s", requestsPerMinute: "6000/min", tokensPerMinute: "3M" }, pricing: "GPU hours amortised per token at good utilisation.", keywords: ["llm", "gpu", "open source"] },
    { id: "aws.sagemaker_endpoint", type: "compute.k8s_service", title: "Amazon SageMaker endpoint", vendor: "AWS", cloud: "aws", mark: "SM", color: AWS.ml, description: "Real-time ML inference endpoint with auto scaling.", params: { cpu: 4, memory: 16, serviceTime: "40ms", podStartup: "5m" }, pricing: "Instances priced at Fargate-equivalent vCPU/GB rates (ml.* instances carry a premium).", keywords: ["ml", "inference"] },
  ]),

  ...group("batch", [
    { id: "aws.emr", type: "batch.spark", title: "Amazon EMR (Spark)", vendor: "AWS", cloud: "aws", mark: "EMR", color: AWS.analytics, description: "Spark on EC2 clusters with the EMR uplift.", params: { platform: "emr" } },
    { id: "aws.emr_serverless", type: "batch.spark", title: "Amazon EMR Serverless", vendor: "AWS", cloud: "aws", mark: "EMR", color: AWS.analytics, description: "Spark without clusters, billed per vCPU and GB.", params: { platform: "emr", startup: "90s" }, prices: { "aws.ec2.m5_xlarge.hour": "aws.emr_serverless.worker_4x16.hour", "aws.emr.uplift.m5_xlarge.hour": "included" } },
    { id: "aws.glue", type: "batch.spark", title: "AWS Glue (Spark)", vendor: "AWS", cloud: "aws", mark: "GLU", color: AWS.analytics, description: "Serverless Spark ETL billed per DPU-hour.", params: { platform: "glue" } },
    { id: "databricks.jobs", type: "batch.spark", title: "Databricks Jobs", vendor: "Databricks", cloud: "saas", mark: "DBX", color: DATABRICKS, description: "Spark jobs on jobs compute (DBUs + cloud VMs).", params: { platform: "databricks" } },
    { id: "gcp.dataproc", type: "batch.spark", title: "Dataproc", vendor: "Google Cloud", cloud: "gcp", mark: "DP", color: GCP.blue, description: "Managed Spark and Hadoop clusters.", params: { platform: "dataproc" } },
    { id: "gcp.dataproc_serverless", type: "batch.spark", title: "Google Cloud Serverless for Apache Spark", vendor: "Google Cloud", cloud: "gcp", mark: "DPS", color: GCP.blue, description: "Batch Spark billed per DCU-hour.", params: { platform: "dataproc", startup: "60s" }, prices: { "gcp.dataproc.n2_standard_4.hour": "gcp.dataproc_serverless.executor_4dcu.hour" } },
    { id: "azure.synapse_spark", type: "batch.spark", title: "Azure Synapse Spark pools", vendor: "Microsoft", cloud: "azure", mark: "SYN", color: AZ, description: "Spark pools in Synapse workspaces.", params: { platform: "emr", startup: "3m" }, pricing: "vCore-hours approximated as EC2 + EMR uplift." },
    { id: "apache.spark", type: "batch.spark", title: "Apache Spark (Kubernetes)", vendor: "Apache", cloud: "self", mark: "SPK", color: "#E25A1C", description: "Spark on the Kubernetes operator.", params: { platform: "emr", startup: "2m" }, prices: { "aws.emr.uplift.m5_xlarge.hour": "included" } },
    { id: "pandas", type: "batch.python", title: "pandas job", vendor: "pandas", cloud: "self", mark: "PD", color: "#150458", description: "Single-node DataFrame job (in-memory).", params: { engine: "pandas" } },
    { id: "polars", type: "batch.python", title: "Polars job", vendor: "Polars", cloud: "self", mark: "PL", color: "#0075FF", description: "Multi-threaded, lazy DataFrame engine.", params: { engine: "polars", throughput: "200MB/s" } },
    { id: "duckdb", type: "batch.python", title: "DuckDB job", vendor: "DuckDB", cloud: "self", mark: "DDB", color: "#C9A800", description: "In-process columnar SQL over Parquet.", params: { engine: "duckdb", throughput: "300MB/s" } },
    { id: "aws.batch", type: "batch.python", title: "AWS Batch", vendor: "AWS", cloud: "aws", mark: "BAT", color: AWS.compute, description: "Containerised batch jobs on Fargate or EC2.", params: { startup: "90s" } },
    { id: "gcp.cloud_run_jobs", type: "batch.python", title: "Cloud Run jobs", vendor: "Google Cloud", cloud: "gcp", mark: "CRJ", color: GCP.blue, description: "Run-to-completion containers.", params: { startup: "15s" }, prices: { "aws.fargate.vcpu_hour": "gcp.cloudrun.vcpu_hour", "aws.fargate.gb_hour": "gcp.cloudrun.gib_hour" } },
    { id: "ray", type: "batch.python", title: "Ray", vendor: "Anyscale", cloud: "self", mark: "RAY", color: "#028CF0", description: "Distributed Python for data and ML pipelines.", params: { throughput: "150MB/s", cpu: 8, memory: "32GB", startup: "2m" } },
    { id: "dask", type: "batch.python", title: "Dask", vendor: "Dask", cloud: "self", mark: "DSK", color: "#E8A400", description: "Parallel pandas-style computing.", params: { throughput: "120MB/s", cpu: 8, memory: "32GB", startup: "90s" } },
  ]),

  ...group("transform", [
    { id: "dbt.core", type: "batch.dbt_model", title: "dbt Core model", vendor: "dbt Labs", cloud: "self", mark: "dbt", color: "#FF694B", description: "SQL model compiled by dbt Core.", keywords: ["sql", "elt"] },
    { id: "dbt.cloud", type: "batch.dbt_model", title: "dbt Cloud model", vendor: "dbt Labs", cloud: "saas", mark: "dbt", color: "#FF694B", description: "Model scheduled by dbt Cloud jobs.", pricing: "Seats and model-build fees are not modelled; warehouse compute is.", keywords: ["sql"] },
    { id: "sqlmesh", type: "batch.dbt_model", title: "SQLMesh model", vendor: "Fivetran", cloud: "self", mark: "SQM", color: "#3B4D7A", description: "Versioned SQL models with virtual environments.", params: { materialization: "incremental" } },
    { id: "gcp.dataform", type: "batch.dbt_model", title: "Dataform", vendor: "Google Cloud", cloud: "gcp", mark: "DFM", color: GCP.blue, description: "SQLX workflows in BigQuery." },
    { id: "snowflake.dynamic_tables", type: "batch.dbt_model", title: "Snowflake Dynamic Tables", vendor: "Snowflake", cloud: "saas", mark: "DT", color: SNOWFLAKE, description: "Declarative tables refreshed to a target lag.", params: { materialization: "incremental", schedule: "every 15m" } },
    { id: "databricks.lakeflow", type: "batch.dbt_model", title: "Lakeflow Declarative Pipelines", vendor: "Databricks", cloud: "saas", mark: "LDP", color: DATABRICKS, description: "Declarative pipelines (formerly Delta Live Tables).", params: { materialization: "incremental" } },
    { id: "coalesce", type: "batch.dbt_model", title: "Coalesce", vendor: "Coalesce", cloud: "saas", mark: "CO", color: "#1E40AF", description: "Column-aware transformation builder for Snowflake." },
  ]),

  ...group("lake", [
    { id: "aws.s3", type: "storage.s3", title: "Amazon S3", vendor: "AWS", cloud: "aws", mark: "S3", color: AWS.storage, description: "Object storage (Standard class by default).", terraform: true },
    { id: "aws.s3_express", type: "storage.s3", title: "S3 Express One Zone", vendor: "AWS", cloud: "aws", mark: "S3X", color: AWS.storage, description: "Single-AZ, single-digit-millisecond object storage.", prices: { "aws.s3.standard.gb_month": "aws.s3_express.gb_month", "aws.s3.put.per_1k": "aws.s3_express.put.per_1k" } },
    { id: "gcp.gcs", type: "storage.s3", title: "Google Cloud Storage", vendor: "Google Cloud", cloud: "gcp", mark: "GCS", color: GCP.blue, description: "Object storage, Standard class.", prices: { "aws.s3.standard.gb_month": "gcp.gcs.standard.gb_month", "aws.s3.put.per_1k": "gcp.gcs.class_a.per_1k", "aws.s3.get.per_1k": "gcp.gcs.class_b.per_1k" } },
    { id: "azure.adls", type: "storage.s3", title: "Azure Data Lake Storage Gen2", vendor: "Microsoft", cloud: "azure", mark: "ADLS", color: AZ, description: "Blob storage with a hierarchical namespace, hot tier.", prices: { "aws.s3.standard.gb_month": "azure.blob.hot.gb_month", "aws.s3.put.per_1k": "azure.blob.write.per_1k", "aws.s3.get.per_1k": "azure.blob.read.per_1k" }, keywords: ["blob"] },
    { id: "cloudflare.r2", type: "storage.s3", title: "Cloudflare R2", vendor: "Cloudflare", cloud: "saas", mark: "R2", color: "#F38020", description: "S3-compatible storage with zero egress fees.", prices: { "aws.s3.standard.gb_month": "cloudflare.r2.gb_month", "aws.s3.put.per_1k": "cloudflare.r2.class_a.per_1k", "aws.s3.get.per_1k": "cloudflare.r2.class_b.per_1k" } },
    { id: "backblaze.b2", type: "storage.s3", title: "Backblaze B2", vendor: "Backblaze", cloud: "saas", mark: "B2", color: "#E21E29", description: "Low-cost S3-compatible storage.", prices: { "aws.s3.standard.gb_month": "backblaze.b2.gb_month", "aws.s3.put.per_1k": "included", "aws.s3.get.per_1k": "included" } },
    { id: "minio", type: "storage.s3", title: "MinIO", vendor: "MinIO", cloud: "self", mark: "MIN", color: "#C72E49", description: "Self-hosted S3-compatible object store.", prices: { "aws.s3.standard.gb_month": "selfhosted.object.gb_month", "aws.s3.put.per_1k": "included", "aws.s3.get.per_1k": "included" } },
    { id: "apache.iceberg", type: "storage.iceberg", title: "Apache Iceberg table", vendor: "Apache", cloud: "self", mark: "ICE", color: "#2E86C1", description: "Open table format with snapshots and hidden partitioning (Terraform: S3 bucket + Glue catalog).", keywords: ["lakehouse"], terraform: true },
    { id: "delta_lake", type: "storage.iceberg", title: "Delta Lake table", vendor: "Linux Foundation", cloud: "self", mark: "DL", color: "#00ADD4", description: "Transaction log over Parquet files.", keywords: ["lakehouse", "delta"] },
    { id: "apache.hudi", type: "storage.iceberg", title: "Apache Hudi table", vendor: "Apache", cloud: "self", mark: "HUDI", color: "#D18E00", description: "Upsert-friendly table format (copy-on-write / merge-on-read).", keywords: ["lakehouse"] },
    { id: "aws.s3_tables", type: "storage.iceberg", title: "Amazon S3 Tables", vendor: "AWS", cloud: "aws", mark: "S3T", color: AWS.storage, description: "Managed Iceberg tables with automatic compaction.", params: { compaction: true }, prices: { "aws.s3.standard.gb_month": "aws.s3_tables.gb_month" }, keywords: ["iceberg"] },
    { id: "gcp.biglake", type: "storage.iceberg", title: "BigLake Iceberg tables", vendor: "Google Cloud", cloud: "gcp", mark: "BL", color: GCP.blue, description: "Iceberg tables on Cloud Storage, queryable from BigQuery.", prices: { "aws.s3.standard.gb_month": "gcp.gcs.standard.gb_month", "aws.s3.put.per_1k": "gcp.gcs.class_a.per_1k" } },
    { id: "azure.onelake", type: "storage.iceberg", title: "Microsoft OneLake (Delta)", vendor: "Microsoft", cloud: "azure", mark: "OL", color: AZ, description: "Fabric's tenant-wide lake of Delta tables.", prices: { "aws.s3.standard.gb_month": "azure.blob.hot.gb_month", "aws.s3.put.per_1k": "azure.blob.write.per_1k" } },
  ]),

  ...group("databases", [
    { id: "aws.rds_postgres", type: "storage.postgres", title: "Amazon RDS for PostgreSQL", vendor: "AWS", cloud: "aws", mark: "RDS", color: AWS.database, description: "Managed PostgreSQL instances.", terraform: true },
    { id: "aws.rds_mysql", type: "storage.postgres", title: "Amazon RDS for MySQL", vendor: "AWS", cloud: "aws", mark: "RDS", color: AWS.database, description: "Managed MySQL instances.", pricing: "Modelled with the PostgreSQL write profile and RDS prices." },
    { id: "aws.aurora_postgres", type: "storage.postgres", title: "Amazon Aurora PostgreSQL", vendor: "AWS", cloud: "aws", mark: "AUR", color: AWS.database, description: "Cloud-native Postgres with shared distributed storage.", params: { writeEfficiency: 1.2 }, prices: { "aws.rds.pg.r6g_large.hour": "aws.aurora.pg.r6g_large.hour", "aws.rds.storage.gb_month": "aws.aurora.storage.gb_month" }, pricing: "I/O charges (standard configuration) not modelled." },
    { id: "gcp.cloud_sql", type: "storage.postgres", title: "Cloud SQL for PostgreSQL", vendor: "Google Cloud", cloud: "gcp", mark: "SQL", color: GCP.blue, description: "Managed PostgreSQL on Google Cloud.", prices: { "aws.rds.pg.r6g_large.hour": "gcp.cloudsql.pg.2vcpu_16gb.hour", "aws.rds.storage.gb_month": "gcp.cloudsql.storage.gb_month" } },
    { id: "gcp.alloydb", type: "storage.postgres", title: "AlloyDB for PostgreSQL", vendor: "Google Cloud", cloud: "gcp", mark: "ADB", color: GCP.blue, description: "Postgres-compatible with a disaggregated storage layer.", params: { writeEfficiency: 1.3 }, prices: { "aws.rds.pg.r6g_large.hour": "gcp.alloydb.2vcpu_16gb.hour", "aws.rds.storage.gb_month": "gcp.cloudsql.storage.gb_month" } },
    { id: "azure.postgres_flexible", type: "storage.postgres", title: "Azure Database for PostgreSQL", vendor: "Microsoft", cloud: "azure", mark: "PG", color: AZ, description: "Flexible server deployment.", prices: { "aws.rds.pg.r6g_large.hour": "azure.pg_flexible.e2ds_v5.hour" } },
    { id: "azure.sql_database", type: "storage.postgres", title: "Azure SQL Database", vendor: "Microsoft", cloud: "azure", mark: "SQL", color: AZ, description: "Managed SQL Server engine.", pricing: "vCore pricing approximated with the PostgreSQL class table." },
    { id: "gcp.spanner", type: "storage.nosql", title: "Spanner", vendor: "Google Cloud", cloud: "gcp", mark: "SPN", color: GCP.blue, description: "Globally consistent relational database scaled in nodes.", params: { billing: "nodes", nodes: 3, writesPerNode: "1.8k/s", partitionLimit: 0, writeLatency: "8ms" }, prices: { "aws.ec2.i4i_xlarge.hour": "gcp.spanner.node_hour" } },
    { id: "neon", type: "storage.postgres", title: "Neon", vendor: "Databricks", cloud: "saas", mark: "NEON", color: "#00C987", description: "Serverless Postgres with branching.", prices: { "aws.rds.pg.r6g_large.hour": "neon.compute.2cu.hour" } },
    { id: "supabase", type: "storage.postgres", title: "Supabase", vendor: "Supabase", cloud: "saas", mark: "SUPA", color: "#3ECF8E", description: "Postgres with auth, storage and realtime APIs.", prices: { "aws.rds.pg.r6g_large.hour": "supabase.compute.large.hour" } },
    { id: "cockroachdb", type: "storage.postgres", title: "CockroachDB", vendor: "Cockroach Labs", cloud: "saas", mark: "CRDB", color: "#6933FF", description: "Distributed SQL with serializable transactions.", params: { writeLatency: "15ms", multiAz: true }, pricing: "Approximated with RDS-class instance prices." },
    { id: "timescale", type: "storage.postgres", title: "TimescaleDB (Tiger Cloud)", vendor: "Tiger Data", cloud: "saas", mark: "TS", color: "#E0A000", description: "Postgres for time series with hypertables.", params: { writeEfficiency: 1.5 }, pricing: "Approximated with RDS-class instance prices." },
    { id: "planetscale", type: "storage.postgres", title: "PlanetScale", vendor: "PlanetScale", cloud: "saas", mark: "PS", color: "#1F2937", description: "Vitess-based MySQL (and Postgres) with branching.", pricing: "Approximated with RDS-class instance prices." },
    { id: "postgres.self_hosted", type: "storage.postgres", title: "PostgreSQL (self-managed)", vendor: "PostgreSQL", cloud: "self", mark: "PG", color: "#336791", description: "PostgreSQL on your own instances.", prices: { "aws.rds.pg.r6g_large.hour": "aws.ec2.r6g_large.hour", "aws.rds.storage.gb_month": "aws.ebs.gp3.gb_month" } },
  ]),

  ...group("cache", [
    { id: "aws.elasticache", type: "storage.redis", title: "Amazon ElastiCache (Valkey)", vendor: "AWS", cloud: "aws", mark: "EC", color: AWS.database, description: "Managed Valkey/Redis OSS clusters.", terraform: true, keywords: ["redis", "valkey"] },
    { id: "aws.memorydb", type: "storage.redis", title: "Amazon MemoryDB", vendor: "AWS", cloud: "aws", mark: "MDB", color: AWS.database, description: "Durable Redis-compatible database (multi-AZ log).", params: { nodeHourly: R("aws.memorydb.r6g_large.hour"), opsPerNode: "60k/s" }, keywords: ["redis"] },
    { id: "gcp.memorystore", type: "storage.redis", title: "Memorystore for Valkey", vendor: "Google Cloud", cloud: "gcp", mark: "MS", color: GCP.blue, description: "Managed Valkey/Redis on Google Cloud.", pricing: "Priced as ElastiCache nodes; set nodeHourly from your tier.", keywords: ["redis"] },
    { id: "azure.managed_redis", type: "storage.redis", title: "Azure Managed Redis", vendor: "Microsoft", cloud: "azure", mark: "AMR", color: AZ, description: "Redis Enterprise-based managed cache.", pricing: "Priced as ElastiCache nodes; set nodeHourly from your tier.", keywords: ["redis"] },
    { id: "redis.cloud", type: "storage.redis", title: "Redis Cloud", vendor: "Redis", cloud: "saas", mark: "RC", color: "#DC382D", description: "Managed Redis with modules (JSON, search).", pricing: "Priced as ElastiCache nodes." },
    { id: "upstash", type: "storage.redis", title: "Upstash Redis", vendor: "Upstash", cloud: "saas", mark: "UP", color: "#00C98D", description: "Serverless Redis over HTTP.", params: { opsPerNode: "10k/s" }, pricing: "Per-command pricing not modelled; set costFactor from your bill." },
    { id: "valkey", type: "storage.redis", title: "Valkey (self-managed)", vendor: "Linux Foundation", cloud: "self", mark: "VK", color: "#6983FF", description: "Open-source Redis fork on your instances.", params: { nodeHourly: R("aws.ec2.r6g_large.hour") }, keywords: ["redis"] },
    { id: "dragonfly", type: "storage.redis", title: "Dragonfly", vendor: "DragonflyDB", cloud: "self", mark: "DFY", color: "#5C2DFF", description: "Multi-threaded Redis-compatible store.", params: { opsPerNode: "400k/s", nodeHourly: R("aws.ec2.r6g_large.hour") }, keywords: ["redis"] },
    { id: "memcached", type: "storage.redis", title: "Memcached", vendor: "Memcached", cloud: "self", mark: "MC", color: "#2E7D32", description: "Volatile multi-threaded cache (no replication).", params: { replicasPerShard: 0, opsPerNode: "150k/s", nodeHourly: R("aws.ec2.r6g_large.hour") } },
  ]),

  ...group("nosql", [
    { id: "aws.dynamodb", type: "storage.nosql", title: "Amazon DynamoDB (on-demand)", vendor: "AWS", cloud: "aws", mark: "DDB", color: AWS.database, description: "Serverless key-value tables billed per request.", params: { billing: "on_demand" }, keywords: ["key-value"] },
    { id: "aws.dynamodb_provisioned", type: "storage.nosql", title: "Amazon DynamoDB (provisioned)", vendor: "AWS", cloud: "aws", mark: "DDB", color: AWS.database, description: "Reserved write capacity units.", params: { billing: "provisioned" }, keywords: ["key-value"] },
    { id: "aws.keyspaces", type: "storage.nosql", title: "Amazon Keyspaces", vendor: "AWS", cloud: "aws", mark: "KS", color: AWS.database, description: "Serverless Cassandra-compatible tables.", params: { billing: "on_demand" }, prices: { "aws.dynamodb.ondemand.wru.per_million": "aws.keyspaces.ondemand.wru.per_million" }, keywords: ["cassandra"] },
    { id: "aws.documentdb", type: "storage.nosql", title: "Amazon DocumentDB", vendor: "AWS", cloud: "aws", mark: "DOC", color: AWS.database, description: "MongoDB-compatible document database.", params: { billing: "nodes", nodes: 1, writesPerNode: "8k/s", partitionLimit: 0 }, prices: { "aws.ec2.i4i_xlarge.hour": "aws.documentdb.r6g_large.hour" }, keywords: ["mongodb"] },
    { id: "gcp.bigtable", type: "storage.nosql", title: "Bigtable", vendor: "Google Cloud", cloud: "gcp", mark: "BT", color: GCP.blue, description: "Wide-column store scaled in nodes (~10k writes/s each).", params: { billing: "nodes", nodes: 3, writesPerNode: "10k/s" }, prices: { "aws.ec2.i4i_xlarge.hour": "gcp.bigtable.node_hour" }, keywords: ["hbase"] },
    { id: "gcp.firestore", type: "storage.nosql", title: "Firestore", vendor: "Google Cloud", cloud: "gcp", mark: "FS", color: GCP.yellow, description: "Serverless document database.", params: { billing: "on_demand", maxWriteRate: "10k/s", partitionLimit: "500/s" }, prices: { "aws.dynamodb.ondemand.wru.per_million": "gcp.firestore.writes.per_million", "aws.dynamodb.storage.gb_month": "gcp.firestore.storage.gb_month" }, pricing: "Writes billed per document regardless of size up to 1 KB units." },
    { id: "azure.cosmos_db", type: "storage.nosql", title: "Azure Cosmos DB (provisioned)", vendor: "Microsoft", cloud: "azure", mark: "COS", color: AZ, description: "Multi-model database billed in request units per second.", params: { billing: "provisioned", writeCapacity: "30k/s", unitsPerWrite: 6, partitionLimit: "10k/s" }, prices: { "aws.dynamodb.provisioned.wcu_hour": "azure.cosmos.provisioned.ru_hour", "aws.dynamodb.storage.gb_month": "azure.cosmos.storage.gb_month" }, pricing: "≈6 RU per 1 KB write with default indexing." },
    { id: "azure.cosmos_db_serverless", type: "storage.nosql", title: "Azure Cosmos DB (serverless)", vendor: "Microsoft", cloud: "azure", mark: "COS", color: AZ, description: "Pay-per-RU containers for spiky workloads.", params: { billing: "on_demand", maxWriteRate: "5k/s", unitsPerWrite: 6, partitionLimit: "10k/s" }, prices: { "aws.dynamodb.ondemand.wru.per_million": "azure.cosmos.serverless.per_million_ru", "aws.dynamodb.storage.gb_month": "azure.cosmos.storage.gb_month" } },
    { id: "mongodb.atlas", type: "storage.nosql", title: "MongoDB Atlas", vendor: "MongoDB", cloud: "saas", mark: "MDB", color: "#00684A", description: "Managed MongoDB replica sets and sharded clusters.", params: { billing: "nodes", nodes: 1, writesPerNode: "10k/s", partitionLimit: 0 }, prices: { "aws.ec2.i4i_xlarge.hour": "mongodb.atlas.m30.hour" }, pricing: "Each 'node' is one M30 replica set (one per shard)." },
    { id: "apache.cassandra", type: "storage.nosql", title: "Apache Cassandra", vendor: "Apache", cloud: "self", mark: "CAS", color: "#1287B1", description: "Masterless wide-column store, linear write scaling.", params: { billing: "nodes", nodes: 6, writesPerNode: "12k/s" } },
    { id: "scylladb", type: "storage.nosql", title: "ScyllaDB", vendor: "ScyllaDB", cloud: "self", mark: "SCY", color: "#2FA4B9", description: "Shard-per-core Cassandra-compatible database.", params: { billing: "nodes", nodes: 3, writesPerNode: "50k/s" } },
    { id: "datastax.astra", type: "storage.nosql", title: "DataStax Astra DB", vendor: "IBM", cloud: "saas", mark: "AST", color: "#6D28D9", description: "Serverless Cassandra with vector search.", params: { billing: "on_demand" }, pricing: "Approximated with DynamoDB on-demand request pricing." },
    { id: "couchbase", type: "storage.nosql", title: "Couchbase Capella", vendor: "Couchbase", cloud: "saas", mark: "CB", color: "#EA2328", description: "Document database with memory-first architecture.", params: { billing: "nodes", nodes: 3, writesPerNode: "20k/s" }, pricing: "Nodes priced as i4i.xlarge-class instances." },
    { id: "aerospike", type: "storage.nosql", title: "Aerospike", vendor: "Aerospike", cloud: "self", mark: "AS", color: "#C22127", description: "Hybrid-memory key-value store for real-time decisioning.", params: { billing: "nodes", nodes: 3, writesPerNode: "80k/s", writeLatency: "1ms" } },
    { id: "apache.hbase", type: "storage.nosql", title: "Apache HBase", vendor: "Apache", cloud: "self", mark: "HB", color: "#B91C1C", description: "Wide-column store on HDFS.", params: { billing: "nodes", nodes: 5, writesPerNode: "8k/s" } },
  ]),

  ...group("realtime_olap", [
    { id: "clickhouse.cloud", type: "storage.clickhouse", title: "ClickHouse Cloud", vendor: "ClickHouse", cloud: "saas", mark: "CH", color: "#E0B000", description: "Serverless ClickHouse with separated storage.", keywords: ["olap"] },
    { id: "clickhouse", type: "storage.clickhouse", title: "ClickHouse (self-managed)", vendor: "ClickHouse", cloud: "self", mark: "CH", color: "#E0B000", description: "ClickHouse on your own nodes.", keywords: ["olap"] },
    { id: "apache.druid", type: "storage.clickhouse", title: "Apache Druid", vendor: "Apache", cloud: "self", mark: "DRU", color: "#1CA9C9", description: "Real-time ingestion with segment-based OLAP.", params: { insertThroughputPerNode: "100k/s" } },
    { id: "imply", type: "storage.clickhouse", title: "Imply Polaris", vendor: "Imply", cloud: "saas", mark: "IMP", color: "#5C5EE8", description: "Managed Druid.", params: { insertThroughputPerNode: "100k/s" } },
    { id: "apache.pinot", type: "storage.clickhouse", title: "Apache Pinot", vendor: "Apache", cloud: "self", mark: "PIN", color: "#D9531E", description: "User-facing analytics with upserts.", params: { insertThroughputPerNode: "120k/s" } },
    { id: "startree", type: "storage.clickhouse", title: "StarTree Cloud", vendor: "StarTree", cloud: "saas", mark: "STR", color: "#6B4BD8", description: "Managed Apache Pinot.", params: { insertThroughputPerNode: "120k/s" } },
    { id: "starrocks", type: "storage.clickhouse", title: "StarRocks", vendor: "Linux Foundation", cloud: "self", mark: "SR", color: "#4E7BF6", description: "MPP OLAP with primary-key tables.", params: { insertThroughputPerNode: "150k/s" } },
    { id: "tinybird", type: "storage.clickhouse", title: "Tinybird", vendor: "Tinybird", cloud: "saas", mark: "TB", color: "#1FCC83", description: "ClickHouse-based real-time APIs.", pricing: "Approximated with ClickHouse node pricing." },
    { id: "influxdb", type: "storage.clickhouse", title: "InfluxDB 3", vendor: "InfluxData", cloud: "saas", mark: "INF", color: "#22ADF6", description: "Time-series database on Parquet.", params: { insertThroughputPerNode: "300k/s" } },
    { id: "aws.timestream", type: "storage.clickhouse", title: "Amazon Timestream for InfluxDB", vendor: "AWS", cloud: "aws", mark: "TSM", color: AWS.database, description: "Managed InfluxDB on AWS.", params: { insertThroughputPerNode: "200k/s" }, pricing: "Approximated with ClickHouse node pricing." },
    { id: "questdb", type: "storage.clickhouse", title: "QuestDB", vendor: "QuestDB", cloud: "self", mark: "QDB", color: "#A23154", description: "Column-oriented time-series database.", params: { insertThroughputPerNode: "500k/s" } },
  ]),

  ...group("search", [
    { id: "aws.opensearch", type: "storage.search", title: "Amazon OpenSearch Service", vendor: "AWS", cloud: "aws", mark: "OS", color: AWS.analytics, description: "Managed OpenSearch domains.", params: { billing: "nodes" } },
    { id: "aws.opensearch_serverless", type: "storage.search", title: "OpenSearch Serverless", vendor: "AWS", cloud: "aws", mark: "OSS", color: AWS.analytics, description: "Collections billed in OCUs (min. 2 indexing + 2 search).", params: { billing: "serverless", nodes: 2, searchUnits: 2, refreshInterval: "10s" } },
    { id: "elastic.cloud", type: "storage.search", title: "Elastic Cloud", vendor: "Elastic", cloud: "saas", mark: "ES", color: "#00A9A5", description: "Managed Elasticsearch deployments.", params: { billing: "nodes", unitPrice: R("elastic.cloud.node_hour") }, keywords: ["elasticsearch", "elk"] },
    { id: "elasticsearch", type: "storage.search", title: "Elasticsearch (self-managed)", vendor: "Elastic", cloud: "self", mark: "ES", color: "#00A9A5", description: "Elasticsearch on your own nodes.", params: { billing: "nodes" }, prices: { "aws.opensearch.r6g_large.hour": "aws.ec2.r6g_large.hour" }, keywords: ["elk"] },
    { id: "opensearch", type: "storage.search", title: "OpenSearch (self-managed)", vendor: "Linux Foundation", cloud: "self", mark: "OS", color: "#005EB8", description: "OpenSearch on your own nodes.", params: { billing: "nodes" }, prices: { "aws.opensearch.r6g_large.hour": "aws.ec2.r6g_large.hour" } },
    { id: "grafana.loki", type: "storage.search", title: "Grafana Cloud Logs (Loki)", vendor: "Grafana Labs", cloud: "saas", mark: "LOKI", color: "#F46800", description: "Label-indexed log aggregation.", params: { billing: "per_gb", unitPrice: R("grafana.cloud.logs.gb"), refreshInterval: "2s" }, keywords: ["logs"] },
    { id: "datadog.logs", type: "storage.search", title: "Datadog Log Management", vendor: "Datadog", cloud: "saas", mark: "DD", color: "#632CA6", description: "Log ingestion with indexed retention.", params: { billing: "per_gb", unitPrice: R("datadog.logs.ingest.gb"), indexPricePerMillion: R("datadog.logs.index.per_million") }, keywords: ["logs", "observability"] },
    { id: "splunk", type: "storage.search", title: "Splunk Cloud", vendor: "Cisco", cloud: "saas", mark: "SPL", color: "#4E9A06", description: "Log search and SIEM.", params: { billing: "per_gb" }, pricing: "Ingest-based licences approximated per GB; workload pricing differs." },
    { id: "aws.cloudwatch_logs", type: "storage.search", title: "Amazon CloudWatch Logs", vendor: "AWS", cloud: "aws", mark: "CWL", color: AWS.mgmt, description: "Log groups with Logs Insights queries.", params: { billing: "per_gb", unitPrice: R("aws.cloudwatch.logs.ingest.gb"), refreshInterval: "5s" } },
    { id: "gcp.cloud_logging", type: "storage.search", title: "Cloud Logging", vendor: "Google Cloud", cloud: "gcp", mark: "LOG", color: GCP.blue, description: "Log buckets with Log Analytics.", params: { billing: "per_gb", unitPrice: R("gcp.logging.ingest.gib") } },
    { id: "azure.log_analytics", type: "storage.search", title: "Azure Monitor Logs", vendor: "Microsoft", cloud: "azure", mark: "LA", color: AZ, description: "Log Analytics workspaces (KQL).", params: { billing: "per_gb", unitPrice: R("azure.loganalytics.gb") } },
    { id: "apache.solr", type: "storage.search", title: "Apache Solr", vendor: "Apache", cloud: "self", mark: "SOLR", color: "#D9411E", description: "Lucene-based search server.", params: { billing: "nodes" }, prices: { "aws.opensearch.r6g_large.hour": "aws.ec2.r6g_large.hour" } },
    { id: "algolia", type: "storage.search", title: "Algolia", vendor: "Algolia", cloud: "saas", mark: "ALG", color: "#003DFF", description: "Hosted search-as-a-service.", params: { billing: "per_gb", maxIngestRate: "5k/s" }, pricing: "Record and request pricing approximated per GB indexed." },
  ]),

  ...group("vector", [
    { id: "pinecone", type: "storage.vector", title: "Pinecone (serverless)", vendor: "Pinecone", cloud: "saas", mark: "PC", color: "#1C17FF", description: "Serverless vector indexes billed per read/write unit.", params: { billing: "serverless" }, keywords: ["rag", "embeddings"] },
    { id: "qdrant.cloud", type: "storage.vector", title: "Qdrant Cloud", vendor: "Qdrant", cloud: "saas", mark: "QD", color: "#DC244C", description: "Managed Qdrant clusters (HNSW + payload filtering).", params: { billing: "nodes", upsertsPerNode: "4k/s", indexDelay: "1s" }, keywords: ["rag"] },
    { id: "weaviate.cloud", type: "storage.vector", title: "Weaviate Cloud", vendor: "Weaviate", cloud: "saas", mark: "WV", color: "#4BA96A", description: "Vector database with hybrid search.", params: { billing: "nodes" }, keywords: ["rag"] },
    { id: "zilliz", type: "storage.vector", title: "Zilliz Cloud (Milvus)", vendor: "Zilliz", cloud: "saas", mark: "ZC", color: "#2F9FD8", description: "Managed Milvus.", params: { billing: "nodes", upsertsPerNode: "5k/s" } },
    { id: "milvus", type: "storage.vector", title: "Milvus (self-managed)", vendor: "Linux Foundation", cloud: "self", mark: "MIL", color: "#00A1EA", description: "Distributed vector database.", params: { billing: "nodes", upsertsPerNode: "5k/s" } },
    { id: "pgvector", type: "storage.vector", title: "pgvector", vendor: "PostgreSQL", cloud: "self", mark: "PGV", color: "#336791", description: "Vector search inside PostgreSQL (HNSW/IVFFlat).", params: { billing: "nodes", nodes: 1, upsertsPerNode: "1k/s", indexDelay: "0s" }, prices: { "vector.node_hour": "aws.rds.pg.r6g_large.hour" } },
    { id: "chroma", type: "storage.vector", title: "Chroma", vendor: "Chroma", cloud: "saas", mark: "CHR", color: "#E0A100", description: "Developer-friendly embedding store.", params: { billing: "nodes", upsertsPerNode: "2k/s" } },
    { id: "lancedb", type: "storage.vector", title: "LanceDB", vendor: "LanceDB", cloud: "self", mark: "LDB", color: "#E04F5F", description: "Embedded vector store on the Lance columnar format.", params: { billing: "nodes", upsertsPerNode: "10k/s", indexDelay: "30s" } },
    { id: "turbopuffer", type: "storage.vector", title: "turbopuffer", vendor: "turbopuffer", cloud: "saas", mark: "TP", color: "#D97706", description: "Object-storage-first vector and full-text search.", params: { billing: "serverless", maxUpsertRate: "10k/s", indexDelay: "1s" }, pricing: "Approximated with serverless write-unit pricing." },
    { id: "gcp.vertex_vector_search", type: "storage.vector", title: "Vertex AI Vector Search", vendor: "Google Cloud", cloud: "gcp", mark: "VVS", color: GCP.blue, description: "Managed ANN (ScaNN) with streaming updates.", params: { billing: "nodes" } },
  ]),

  ...group("warehouses", [
    { id: "snowflake.standard", type: "warehouse.snowflake", title: "Snowflake (Standard)", vendor: "Snowflake", cloud: "saas", mark: "SF", color: SNOWFLAKE, description: "Virtual warehouse, Standard edition credits.", params: { creditPrice: R("snowflake.credit.standard") }, terraform: true },
    { id: "snowflake.enterprise", type: "warehouse.snowflake", title: "Snowflake (Enterprise)", vendor: "Snowflake", cloud: "saas", mark: "SF", color: SNOWFLAKE, description: "Multi-cluster warehouses, Enterprise edition credits.", params: { creditPrice: R("snowflake.credit.enterprise") }, terraform: true },
    { id: "snowflake.business_critical", type: "warehouse.snowflake", title: "Snowflake (Business Critical)", vendor: "Snowflake", cloud: "saas", mark: "SF", color: SNOWFLAKE, description: "Enhanced security edition credits.", params: { creditPrice: R("snowflake.credit.business_critical") }, terraform: true },
    { id: "gcp.bigquery", type: "warehouse.bigquery", title: "BigQuery (on-demand)", vendor: "Google Cloud", cloud: "gcp", mark: "BQ", color: GCP.blue, description: "Serverless warehouse billed per TiB scanned.", params: { pricing: "on_demand" }, terraform: true },
    { id: "gcp.bigquery_standard", type: "warehouse.bigquery", title: "BigQuery Standard edition", vendor: "Google Cloud", cloud: "gcp", mark: "BQ", color: GCP.blue, description: "Autoscaled slots, Standard edition.", params: { pricing: "editions", slotPrice: R("bigquery.standard.slot_hour") }, terraform: true },
    { id: "gcp.bigquery_enterprise", type: "warehouse.bigquery", title: "BigQuery Enterprise edition", vendor: "Google Cloud", cloud: "gcp", mark: "BQ", color: GCP.blue, description: "Autoscaled slots with baseline reservations.", params: { pricing: "editions", slotPrice: R("bigquery.enterprise.slot_hour") }, terraform: true },
    { id: "gcp.bigquery_enterprise_plus", type: "warehouse.bigquery", title: "BigQuery Enterprise Plus", vendor: "Google Cloud", cloud: "gcp", mark: "BQ", color: GCP.blue, description: "Highest edition (CMEK, compliance).", params: { pricing: "editions", slotPrice: R("bigquery.enterprise_plus.slot_hour") }, terraform: true },
    { id: "databricks.sql_serverless", type: "warehouse.databricks_sql", title: "Databricks SQL Serverless", vendor: "Databricks", cloud: "saas", mark: "SQL", color: DATABRICKS, description: "Instant-start SQL warehouses.", params: { dbuPrice: R("databricks.sql_serverless.dbu"), autoStop: "5m" } },
    { id: "databricks.sql_pro", type: "warehouse.databricks_sql", title: "Databricks SQL Pro", vendor: "Databricks", cloud: "saas", mark: "SQL", color: DATABRICKS, description: "Classic-compute SQL warehouses with Photon.", params: { dbuPrice: R("databricks.sql_pro.dbu"), autoStop: "10m" }, pricing: "Cloud VM cost billed separately by your provider is not included." },
    { id: "databricks.sql_classic", type: "warehouse.databricks_sql", title: "Databricks SQL Classic", vendor: "Databricks", cloud: "saas", mark: "SQL", color: DATABRICKS, description: "Entry-level SQL warehouses.", params: { dbuPrice: R("databricks.sql_classic.dbu"), autoStop: "45m" }, pricing: "Cloud VM cost billed separately by your provider is not included." },
    { id: "aws.redshift_serverless", type: "warehouse.query_engine", title: "Amazon Redshift Serverless", vendor: "AWS", cloud: "aws", mark: "RS", color: AWS.analytics, description: "Warehouse billed in RPU-hours while active.", params: { pricing: "per_unit_hour", units: 8, throughputPerUnit: "40MB/s", autoPause: "5m" } },
    { id: "aws.redshift_ra3", type: "warehouse.query_engine", title: "Amazon Redshift (RA3)", vendor: "AWS", cloud: "aws", mark: "RS", color: AWS.analytics, description: "Provisioned RA3 nodes with managed storage.", params: { pricing: "always_on", units: 2, throughputPerUnit: "150MB/s", concurrency: 8 }, prices: { "aws.ec2.r6i_2xlarge.hour": "aws.redshift.ra3_xlplus.hour" } },
    { id: "azure.fabric_warehouse", type: "warehouse.query_engine", title: "Microsoft Fabric Warehouse", vendor: "Microsoft", cloud: "azure", mark: "FAB", color: AZ, description: "Fabric capacity (F64 = 64 CU) shared by workloads.", params: { pricing: "always_on", units: 64, throughputPerUnit: "8MB/s", concurrency: 1 }, prices: { "aws.ec2.r6i_2xlarge.hour": "azure.fabric.cu_hour" } },
    { id: "firebolt", type: "warehouse.query_engine", title: "Firebolt", vendor: "Firebolt", cloud: "saas", mark: "FB", color: "#F72A30", description: "Engines billed per hour while running.", params: { pricing: "per_unit_hour", units: 4, throughputPerUnit: "100MB/s" }, pricing: "Engine hours approximated with Redshift Serverless RPU prices." },
    { id: "teradata", type: "warehouse.query_engine", title: "Teradata VantageCloud", vendor: "Teradata", cloud: "saas", mark: "TD", color: "#F37440", description: "Enterprise MPP warehouse.", params: { pricing: "always_on", units: 4, throughputPerUnit: "150MB/s" }, pricing: "Units priced as r6i.2xlarge instances; licences not included." },
    { id: "snowflake.tables", type: "storage.warehouse_table", title: "Snowflake tables", vendor: "Snowflake", cloud: "saas", mark: "SFT", color: SNOWFLAKE, description: "Managed micro-partitioned tables.", params: { platform: "snowflake" } },
    { id: "gcp.bigquery_tables", type: "storage.warehouse_table", title: "BigQuery datasets", vendor: "Google Cloud", cloud: "gcp", mark: "BQT", color: GCP.blue, description: "Columnar tables with time travel.", params: { platform: "bigquery" } },
    { id: "aws.redshift_tables", type: "storage.warehouse_table", title: "Redshift managed storage", vendor: "AWS", cloud: "aws", mark: "RMS", color: AWS.analytics, description: "RA3 / Serverless managed storage.", params: { platform: "redshift" } },
    { id: "databricks.unity_tables", type: "storage.warehouse_table", title: "Databricks Delta tables", vendor: "Databricks", cloud: "saas", mark: "UCT", color: DATABRICKS, description: "Unity Catalog managed Delta tables.", params: { platform: "databricks" } },
  ]),

  ...group("query_engines", [
    { id: "aws.athena", type: "warehouse.query_engine", title: "Amazon Athena", vendor: "AWS", cloud: "aws", mark: "ATH", color: AWS.analytics, description: "Serverless Trino over S3, billed per TB scanned.", params: { pricing: "per_tib", units: 20, throughputPerUnit: "50MB/s", concurrency: 1 } },
    { id: "azure.synapse_serverless", type: "warehouse.query_engine", title: "Synapse serverless SQL", vendor: "Microsoft", cloud: "azure", mark: "SYN", color: AZ, description: "Pay-per-TB SQL over the lake.", params: { pricing: "per_tib", units: 10, throughputPerUnit: "50MB/s", concurrency: 2 }, prices: { "aws.athena.tib": "azure.synapse.serverless.tib" } },
    { id: "trino", type: "warehouse.query_engine", title: "Trino", vendor: "Trino Software Foundation", cloud: "self", mark: "TRI", color: "#DD00A1", description: "Distributed SQL over lakes and databases.", params: { pricing: "always_on", units: 4, throughputPerUnit: "100MB/s" }, keywords: ["presto"] },
    { id: "starburst", type: "warehouse.query_engine", title: "Starburst Galaxy", vendor: "Starburst", cloud: "saas", mark: "SB", color: "#2B59FF", description: "Managed Trino with auto-suspending clusters.", params: { pricing: "per_unit_hour", units: 4, throughputPerUnit: "100MB/s" }, pricing: "Credits approximated with Redshift Serverless RPU prices." },
    { id: "presto", type: "warehouse.query_engine", title: "Presto", vendor: "Linux Foundation", cloud: "self", mark: "PRE", color: "#5890FF", description: "Interactive SQL on the lake (Velox/C++ workers).", params: { pricing: "always_on", units: 4, throughputPerUnit: "100MB/s" } },
    { id: "dremio", type: "warehouse.query_engine", title: "Dremio", vendor: "Dremio", cloud: "saas", mark: "DRE", color: "#31B48D", description: "Lakehouse engine with reflections (Arrow).", params: { pricing: "per_unit_hour", units: 4, throughputPerUnit: "120MB/s" }, pricing: "Approximated with Redshift Serverless RPU prices." },
    { id: "motherduck", type: "warehouse.query_engine", title: "MotherDuck", vendor: "MotherDuck", cloud: "saas", mark: "MD", color: "#D9B400", description: "Serverless DuckDB with per-user ducklings.", params: { pricing: "per_unit_hour", units: 1, throughputPerUnit: "300MB/s", autoPause: "1m" }, pricing: "Compute-unit hours approximated with RPU prices." },
    { id: "clickhouse.sql", type: "warehouse.query_engine", title: "ClickHouse (as a query engine)", vendor: "ClickHouse", cloud: "saas", mark: "CHQ", color: "#E0B000", description: "ClickHouse Cloud services querying lake data.", params: { pricing: "per_unit_hour", units: 2, throughputPerUnit: "300MB/s" }, pricing: "Approximated with RPU prices." },
  ]),

  ...group("orchestration", [
    { id: "apache.airflow", type: "orchestrator.airflow", title: "Apache Airflow (self-managed)", vendor: "Apache", cloud: "self", mark: "AF", color: "#017CEE", description: "Airflow scheduler and workers on Kubernetes.", params: { platform: "self_hosted" } },
    { id: "aws.mwaa", type: "orchestrator.airflow", title: "Amazon MWAA", vendor: "AWS", cloud: "aws", mark: "MWAA", color: AWS.integration, description: "Managed Workflows for Apache Airflow.", params: { platform: "mwaa" }, terraform: true },
    { id: "gcp.composer", type: "orchestrator.airflow", title: "Cloud Composer", vendor: "Google Cloud", cloud: "gcp", mark: "CMP", color: GCP.blue, description: "Managed Airflow on GKE.", params: { platform: "mwaa", schedulerLatency: "20s" }, prices: { "aws.mwaa.small.hour": "gcp.composer.small.hour" }, pricing: "Additional workers priced like MWAA workers." },
    { id: "astronomer", type: "orchestrator.airflow", title: "Astronomer (Astro)", vendor: "Astronomer", cloud: "saas", mark: "AST", color: "#5A2DFA", description: "Managed Airflow deployments.", params: { platform: "mwaa", schedulerLatency: "10s" }, prices: { "aws.mwaa.small.hour": "astronomer.deployment.hour" } },
    { id: "dagster.plus", type: "orchestrator.dagster", title: "Dagster+", vendor: "Dagster Labs", cloud: "saas", mark: "DG", color: "#4F43DD", description: "Asset-oriented orchestration, hosted control plane.", params: { hourly: R("dagster.plus.hour") } },
    { id: "dagster", type: "orchestrator.dagster", title: "Dagster (self-hosted)", vendor: "Dagster Labs", cloud: "self", mark: "DG", color: "#4F43DD", description: "Open-source Dagster on your infrastructure.", params: { hourly: R("dagster.plus.hour") } },
    { id: "prefect", type: "orchestrator.dagster", title: "Prefect Cloud", vendor: "Prefect", cloud: "saas", mark: "PF", color: "#2D6DF6", description: "Python-native workflows with work pools.", params: { runLaunchLatency: "15s", hourly: R("dagster.plus.hour") }, pricing: "Plan priced like a Dagster+ deployment (indicative)." },
    { id: "kestra", type: "orchestrator.dagster", title: "Kestra", vendor: "Kestra", cloud: "self", mark: "KES", color: "#8405FF", description: "Declarative YAML workflows.", params: { runLaunchLatency: "5s", hourly: R("dagster.plus.hour") } },
    { id: "mage", type: "orchestrator.dagster", title: "Mage", vendor: "Mage", cloud: "self", mark: "MAGE", color: "#6B50D7", description: "Notebook-style pipelines.", params: { runLaunchLatency: "10s", hourly: R("dagster.plus.hour") } },
    { id: "temporal", type: "orchestrator.dagster", title: "Temporal", vendor: "Temporal", cloud: "saas", mark: "TMP", color: "#334155", description: "Durable execution for long-running workflows.", params: { runLaunchLatency: "1s", slots: 200, hourly: R("dagster.plus.hour") }, pricing: "Actions-based pricing not modelled." },
    { id: "aws.step_functions", type: "orchestrator.dagster", title: "AWS Step Functions", vendor: "AWS", cloud: "aws", mark: "SFN", color: AWS.integration, description: "Serverless state machines.", params: { runLaunchLatency: "1s", slots: 1000, hourly: R("included") }, pricing: "State-transition charges not modelled." },
    { id: "azure.data_factory", type: "orchestrator.dagster", title: "Azure Data Factory pipelines", vendor: "Microsoft", cloud: "azure", mark: "ADF", color: AZ, description: "Pipeline orchestration and triggers.", params: { runLaunchLatency: "60s", slots: 50, hourly: R("included") }, pricing: "Activity-run charges not modelled." },
    { id: "github_actions", type: "orchestrator.dagster", title: "GitHub Actions (scheduled)", vendor: "GitHub", cloud: "saas", mark: "GHA", color: "#2088FF", description: "Cron-triggered workflows on hosted runners.", params: { runLaunchLatency: "30s", slots: 20, hourly: R("included") } },
    { id: "k8s.cronjob", type: "orchestrator.dagster", title: "Kubernetes CronJob", vendor: "CNCF", cloud: "self", mark: "CRON", color: "#326CE5", description: "Scheduled pods without a workflow engine.", params: { runLaunchLatency: "10s", slots: 50, hourly: R("included") } },
    { id: "argo_workflows", type: "orchestrator.dagster", title: "Argo Workflows", vendor: "CNCF", cloud: "self", mark: "ARGO", color: "#EF7B4D", description: "Container-native DAGs on Kubernetes.", params: { runLaunchLatency: "15s", slots: 100, hourly: R("included") } },
  ]),

  ...group("bi", [
    { id: "looker", type: "serving.bi_dashboard", title: "Looker", vendor: "Google Cloud", cloud: "gcp", mark: "LK", color: GCP.blue, description: "Semantic-layer BI (LookML).", pricing: "Platform and seat licences are negotiated; set platformFee/licensePerUser." },
    { id: "looker_studio", type: "serving.bi_dashboard", title: "Looker Studio", vendor: "Google Cloud", cloud: "gcp", mark: "LS", color: GCP.blue, description: "Free self-service dashboards.", params: { cacheHitRate: 0.5 } },
    { id: "tableau", type: "serving.bi_dashboard", title: "Tableau Cloud", vendor: "Salesforce", cloud: "saas", mark: "TAB", color: "#E97627", description: "Visual analytics, viewer seats.", params: { licensePerUser: R("tableau.viewer.user_month") } },
    { id: "power_bi", type: "serving.bi_dashboard", title: "Power BI", vendor: "Microsoft", cloud: "azure", mark: "PBI", color: "#C9A200", description: "Microsoft BI with Pro seats.", params: { licensePerUser: R("powerbi.pro.user_month") } },
    { id: "aws.quicksight", type: "serving.bi_dashboard", title: "Amazon QuickSight", vendor: "AWS", cloud: "aws", mark: "QS", color: AWS.analytics, description: "Serverless BI with SPICE caching.", params: { licensePerUser: R("quicksight.reader.user_month"), cacheHitRate: 0.6 } },
    { id: "superset", type: "serving.bi_dashboard", title: "Apache Superset", vendor: "Apache", cloud: "self", mark: "SS", color: "#20A6C9", description: "Open-source dashboards and SQL Lab." },
    { id: "metabase", type: "serving.bi_dashboard", title: "Metabase", vendor: "Metabase", cloud: "self", mark: "MB", color: "#509EE3", description: "Question-based BI for everyone." },
    { id: "lightdash", type: "serving.bi_dashboard", title: "Lightdash", vendor: "Lightdash", cloud: "saas", mark: "LD", color: "#7262FF", description: "BI on top of dbt metrics." },
    { id: "sigma", type: "serving.bi_dashboard", title: "Sigma Computing", vendor: "Sigma", cloud: "saas", mark: "SIG", color: "#1E293B", description: "Spreadsheet-style analysis pushed down to the warehouse.", params: { queriesPerUserHour: 8, cacheHitRate: 0.1 } },
    { id: "hex", type: "serving.bi_dashboard", title: "Hex", vendor: "Hex", cloud: "saas", mark: "HEX", color: "#C2417A", description: "Collaborative notebooks and data apps." },
    { id: "thoughtspot", type: "serving.bi_dashboard", title: "ThoughtSpot", vendor: "ThoughtSpot", cloud: "saas", mark: "TS", color: "#1D232F", description: "Search-driven analytics.", params: { queriesPerUserHour: 6 } },
    { id: "grafana", type: "serving.bi_dashboard", title: "Grafana", vendor: "Grafana Labs", cloud: "saas", mark: "GRA", color: "#F46800", description: "Operational dashboards with auto-refresh.", params: { queriesPerUserHour: 60, activeProfile: "constant", queryScan: "50MB" } },
    { id: "streamlit", type: "serving.bi_dashboard", title: "Streamlit apps", vendor: "Snowflake", cloud: "self", mark: "ST", color: "#FF4B4B", description: "Python data apps.", params: { users: 30 } },
    { id: "qlik", type: "serving.bi_dashboard", title: "Qlik Cloud Analytics", vendor: "Qlik", cloud: "saas", mark: "QLK", color: "#009848", description: "Associative analytics engine.", params: { cacheHitRate: 0.6 } },
  ]),

  ...group("activation", [
    { id: "hightouch", type: "serving.reverse_etl", title: "Hightouch", vendor: "Hightouch", cloud: "saas", mark: "HT", color: "#1F9D55", description: "Composable CDP / reverse ETL syncs.", keywords: ["reverse etl", "cdp"] },
    { id: "census", type: "serving.reverse_etl", title: "Census", vendor: "Fivetran", cloud: "saas", mark: "CEN", color: "#2A6EF4", description: "Warehouse-to-SaaS syncs.", keywords: ["reverse etl"] },
    { id: "braze", type: "serving.reverse_etl", title: "Braze (user tracking API)", vendor: "Braze", cloud: "saas", mark: "BRZ", color: "#E95C33", description: "Customer engagement platform ingesting user attributes.", params: { destinationRateLimit: "833/s", recordsPerRequest: 75, syncInterval: "15m" } },
    { id: "pagerduty", type: "serving.alerts", title: "PagerDuty", vendor: "PagerDuty", cloud: "saas", mark: "PD", color: "#06AC38", description: "On-call paging and incident response." },
    { id: "opsgenie", type: "serving.alerts", title: "Opsgenie", vendor: "Atlassian", cloud: "saas", mark: "OG", color: "#2684FF", description: "Alert routing and on-call schedules." },
    { id: "slack", type: "serving.alerts", title: "Slack", vendor: "Salesforce", cloud: "saas", mark: "SLK", color: "#4A154B", description: "Channel notifications via webhooks (≈1 message/s per channel).", params: { rateLimit: "1/s", latency: "500ms" } },
    { id: "ms_teams", type: "serving.alerts", title: "Microsoft Teams", vendor: "Microsoft", cloud: "saas", mark: "TMS", color: "#5059C9", description: "Channel notifications via workflows.", params: { rateLimit: "4/s", latency: "800ms" } },
    { id: "aws.ses", type: "serving.alerts", title: "Amazon SES", vendor: "AWS", cloud: "aws", mark: "SES", color: AWS.integration, description: "Transactional email.", params: { rateLimit: "14/s", latency: "1s", pricePerMessage: R("aws.ses.per_message") } },
    { id: "aws.sns_push", type: "serving.alerts", title: "Amazon SNS mobile push", vendor: "AWS", cloud: "aws", mark: "SNS", color: AWS.integration, description: "Push notifications to iOS and Android.", params: { rateLimit: "30k/s", latency: "300ms", pricePerMessage: R("aws.sns.push.per_message") } },
    { id: "twilio.sms", type: "serving.alerts", title: "Twilio SMS", vendor: "Twilio", cloud: "saas", mark: "TW", color: "#F22F46", description: "SMS notifications (short code throughput).", params: { rateLimit: "100/s", latency: "2s", pricePerMessage: R("twilio.sms.us.per_message") } },
    { id: "webhooks", type: "serving.alerts", title: "Partner webhooks", vendor: "Custom", cloud: "self", mark: "WH", color: "#64748B", description: "HTTP callbacks to partner systems.", params: { rateLimit: "50/s", latency: "400ms" } },
    { id: "feature_api", type: "serving.app", title: "Online feature API", vendor: "Custom", cloud: "self", mark: "API", color: "#0EA5E9", description: "Low-latency features for model serving.", params: { latency: "5ms" }, keywords: ["ml", "feature store"] },
    { id: "ml_model", type: "serving.app", title: "ML model (real-time scoring)", vendor: "Custom", cloud: "self", mark: "ML", color: "#10B981", description: "Model consuming the stream for decisions.", params: { latency: "15ms" } },
    { id: "data_product", type: "serving.app", title: "Data product / partner feed", vendor: "Custom", cloud: "self", mark: "DP", color: "#8B5CF6", description: "Downstream consumers of a published dataset." },
  ]),

  ...group("quality", [
    { id: "great_expectations", type: "governance.dq_check", title: "Great Expectations (GX)", vendor: "GX", cloud: "self", mark: "GX", color: "#FF6310", description: "Expectation suites run as validation checkpoints." },
    { id: "soda", type: "governance.dq_check", title: "Soda", vendor: "Soda", cloud: "saas", mark: "SODA", color: "#1D4ED8", description: "Data contracts and checks (SodaCL)." },
    { id: "dbt.tests", type: "governance.dq_check", title: "dbt tests", vendor: "dbt Labs", cloud: "self", mark: "dbt", color: "#FF694B", description: "Generic and singular tests on models." },
    { id: "elementary", type: "governance.dq_check", title: "Elementary", vendor: "Elementary", cloud: "saas", mark: "EL", color: "#E91E8C", description: "dbt-native anomaly detection." },
    { id: "confluent.schema_registry", type: "governance.dq_check", title: "Confluent Schema Registry", vendor: "Confluent", cloud: "saas", mark: "SR", color: CONFLUENT, description: "Schema validation and compatibility rules on topics.", params: { throughputPerReplica: "200k/s", latency: "1ms" }, keywords: ["avro", "protobuf", "contracts"] },
    { id: "aws.glue_schema_registry", type: "governance.dq_check", title: "AWS Glue Schema Registry", vendor: "AWS", cloud: "aws", mark: "GSR", color: AWS.analytics, description: "Schema validation for Kafka and Kinesis producers.", params: { throughputPerReplica: "200k/s", latency: "1ms" }, prices: FARGATE_INCLUDED },
    { id: "deequ", type: "governance.dq_check", title: "Deequ", vendor: "AWS Labs", cloud: "self", mark: "DQ", color: "#8C4FFF", description: "Unit tests for data on Spark." },
  ]),

  ...group("privacy", [
    { id: "vault.transform", type: "governance.pii_masking", title: "HashiCorp Vault Transform", vendor: "IBM", cloud: "self", mark: "VLT", color: "#C9A800", description: "Format-preserving encryption and tokenization.", params: { method: "tokenize" } },
    { id: "presidio", type: "governance.pii_masking", title: "Microsoft Presidio", vendor: "Microsoft", cloud: "self", mark: "PRS", color: AZ, description: "NER-based PII detection and anonymisation (slow per record).", params: { method: "mask", throughputPerReplica: "2k/s", latency: "20ms" }, prices: { "pii.tokenization.per_million": "included" } },
    { id: "protegrity", type: "governance.pii_masking", title: "Protegrity", vendor: "Protegrity", cloud: "saas", mark: "PRT", color: "#0A4B8F", description: "Enterprise tokenization vault.", params: { method: "tokenize" } },
    { id: "skyflow", type: "governance.pii_masking", title: "Skyflow", vendor: "Skyflow", cloud: "saas", mark: "SKY", color: "#4C5BF4", description: "Data privacy vault API.", params: { method: "tokenize", latency: "15ms" } },
    { id: "gcp.dlp", type: "governance.pii_masking", title: "Sensitive Data Protection (DLP)", vendor: "Google Cloud", cloud: "gcp", mark: "DLP", color: GCP.blue, description: "Inspection and de-identification API.", params: { method: "mask", latency: "50ms", pricePerGb: R("gcp.dlp.inspect.gb") }, prices: { "pii.tokenization.per_million": "included" } },
    { id: "aws.kms", type: "governance.pii_masking", title: "AWS KMS (field encryption)", vendor: "AWS", cloud: "aws", mark: "KMS", color: AWS.security, description: "Envelope encryption of sensitive fields.", params: { method: "encrypt", latency: "5ms" }, prices: { "pii.tokenization.per_million": "aws.kms.per_million" }, pricing: "One KMS request per record; data-key caching cuts this by orders of magnitude." },
  ]),

  ...group("governance", [
    { id: "datahub", type: "governance.catalog", title: "DataHub", vendor: "Acryl Data", cloud: "self", mark: "DH", color: "#1890FF", description: "Open-source metadata platform.", params: { role: "catalog", selfHostedNodes: 3 } },
    { id: "openmetadata", type: "governance.catalog", title: "OpenMetadata", vendor: "Collate", cloud: "self", mark: "OM", color: "#7147E8", description: "Open-source catalog, lineage and quality.", params: { role: "catalog", selfHostedNodes: 2 } },
    { id: "atlan", type: "governance.catalog", title: "Atlan", vendor: "Atlan", cloud: "saas", mark: "ATL", color: "#2026D2", description: "Active metadata platform.", params: { role: "catalog" }, pricing: "Licence not priced; set platformFee." },
    { id: "collibra", type: "governance.catalog", title: "Collibra", vendor: "Collibra", cloud: "saas", mark: "COL", color: "#0D7BE5", description: "Enterprise data governance and catalog.", params: { role: "catalog" }, pricing: "Licence not priced; set platformFee." },
    { id: "alation", type: "governance.catalog", title: "Alation", vendor: "Alation", cloud: "saas", mark: "ALA", color: "#E05A1E", description: "Data intelligence catalog.", params: { role: "catalog" }, pricing: "Licence not priced; set platformFee." },
    { id: "unity_catalog", type: "governance.catalog", title: "Unity Catalog", vendor: "Databricks", cloud: "saas", mark: "UC", color: DATABRICKS, description: "Governance for tables, files and models.", params: { role: "access_control" } },
    { id: "aws.glue_catalog", type: "governance.catalog", title: "AWS Glue Data Catalog", vendor: "AWS", cloud: "aws", mark: "GDC", color: AWS.analytics, description: "Hive-compatible metastore for the lake.", params: { role: "catalog" } },
    { id: "aws.lake_formation", type: "governance.catalog", title: "AWS Lake Formation", vendor: "AWS", cloud: "aws", mark: "LF", color: AWS.analytics, description: "Fine-grained access control on the lake.", params: { role: "access_control" } },
    { id: "gcp.dataplex", type: "governance.catalog", title: "Dataplex Universal Catalog", vendor: "Google Cloud", cloud: "gcp", mark: "DPX", color: GCP.blue, description: "Catalog, lineage and quality on Google Cloud.", params: { role: "catalog" } },
    { id: "azure.purview", type: "governance.catalog", title: "Microsoft Purview", vendor: "Microsoft", cloud: "azure", mark: "PUR", color: AZ, description: "Data map, classification and lineage.", params: { role: "catalog" } },
    { id: "marquez", type: "governance.catalog", title: "Marquez (OpenLineage)", vendor: "Linux Foundation", cloud: "self", mark: "MQZ", color: "#2D9CDB", description: "Reference OpenLineage metadata server.", params: { role: "lineage", selfHostedNodes: 1 } },
    { id: "montecarlo", type: "governance.catalog", title: "Monte Carlo", vendor: "Monte Carlo", cloud: "saas", mark: "MC", color: "#2C66F6", description: "Data observability: freshness, volume and schema monitors.", params: { role: "observability" }, pricing: "Licence not priced; set platformFee." },
    { id: "datadog", type: "governance.catalog", title: "Datadog", vendor: "Datadog", cloud: "saas", mark: "DD", color: "#632CA6", description: "Infrastructure and pipeline monitoring.", params: { role: "monitoring" }, pricing: "Per-host and per-metric pricing not modelled; set platformFee." },
    { id: "grafana.cloud", type: "governance.catalog", title: "Grafana Cloud", vendor: "Grafana Labs", cloud: "saas", mark: "GC", color: "#F46800", description: "Metrics, logs and traces (LGTM stack).", params: { role: "monitoring" } },
    { id: "prometheus", type: "governance.catalog", title: "Prometheus", vendor: "CNCF", cloud: "self", mark: "PRM", color: "#E6522C", description: "Metrics collection and alerting rules.", params: { role: "monitoring", selfHostedNodes: 2 } },
    { id: "onetrust", type: "governance.catalog", title: "OneTrust", vendor: "OneTrust", cloud: "saas", mark: "OT", color: "#5BA33B", description: "Consent and privacy management.", params: { role: "consent" }, pricing: "Licence not priced; set platformFee." },
    { id: "didomi", type: "governance.catalog", title: "Didomi", vendor: "Didomi", cloud: "saas", mark: "DID", color: "#4C2BCB", description: "Consent management platform (CMP).", params: { role: "consent" } },
    { id: "immuta", type: "governance.catalog", title: "Immuta", vendor: "Immuta", cloud: "saas", mark: "IMM", color: "#0F766E", description: "Policy-based data access control.", params: { role: "access_control" } },
  ]),
];

export const PRESETS: Preset[] = [...CORE_PRESETS, ...SELFHOST_PRESETS];
