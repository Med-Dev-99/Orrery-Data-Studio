/**
 * Price book. Every number carries provenance and a confidence level, because a simulator that hides
 * where its numbers come from cannot be trusted. Prices are public list prices in USD (us-east-1 or the
 * provider's default region) as known at `asOf`. They WILL drift: override any key in a spec with
 * `settings.prices: { "<key>": <usd> }`, or calibrate whole components from your bill (FOCUS export).
 */

import { EUR_USD, hostPriceEntries } from "./hostplans";

export type Confidence = "high" | "medium" | "low";

export interface PriceEntry {
  key: string;
  usd: number;
  unit: string;
  description: string;
  source: string;
  asOf: string;
  confidence: Confidence;
}

const AS_OF = "2025-H2";
const NOV26 = "2026-11";
const eurUsd = (eur: number) => Math.round(eur * EUR_USD * 10000) / 10000;

const ENTRIES: PriceEntry[] = [
  // ---- Object storage
  p("aws.s3.standard.gb_month", 0.023, "GB-month", "S3 Standard storage (first 50 TB)", "AWS public pricing", "high"),
  p("aws.s3.ia.gb_month", 0.0125, "GB-month", "S3 Standard-IA storage", "AWS public pricing", "high"),
  p("aws.s3.glacier_ir.gb_month", 0.004, "GB-month", "S3 Glacier Instant Retrieval storage", "AWS public pricing", "high"),
  p("aws.s3.put.per_1k", 0.005, "1k requests", "S3 PUT/COPY/POST/LIST requests", "AWS public pricing", "high"),
  p("aws.s3.get.per_1k", 0.0004, "1k requests", "S3 GET/SELECT requests", "AWS public pricing", "high"),
  // ---- Streams & queues
  p("aws.kinesis.shard_hour", 0.015, "shard-hour", "Kinesis Data Streams provisioned shard", "AWS public pricing", "high"),
  p("aws.kinesis.put_unit.per_million", 0.014, "1M PUT payload units (25KB)", "Kinesis PUT payload units", "AWS public pricing", "high"),
  p("aws.kinesis.extended_retention.shard_hour", 0.02, "shard-hour", "Kinesis retention beyond 24h (up to 7d)", "AWS public pricing", "medium"),
  p("aws.kinesis.ondemand.stream_hour", 0.04, "stream-hour", "Kinesis on-demand stream", "AWS public pricing", "medium"),
  p("aws.kinesis.ondemand.gb_in", 0.08, "GB", "Kinesis on-demand data ingested", "AWS public pricing", "medium"),
  p("aws.kinesis.ondemand.gb_out", 0.04, "GB", "Kinesis on-demand data retrieved", "AWS public pricing", "medium"),
  p("aws.msk.broker_hour.m5_large", 0.21, "broker-hour", "MSK provisioned broker kafka.m5.large", "AWS public pricing", "high"),
  p("aws.msk.storage.gb_month", 0.1, "GB-month", "MSK broker EBS storage", "AWS public pricing", "high"),
  p("gcp.pubsub.tib", 40, "TiB", "Pub/Sub message throughput (publish + deliver)", "GCP public pricing", "medium"),
  p("gcp.pubsub.storage.gib_month", 0.27, "GiB-month", "Pub/Sub retained message storage", "GCP public pricing", "medium"),
  p("aws.sqs.per_million", 0.4, "1M requests", "SQS standard requests (64KB chunks)", "AWS public pricing", "high"),
  p("aws.firehose.gb", 0.029, "GB ingested", "Data Firehose ingestion (first 500 TB/month)", "AWS public pricing", "medium"),
  p("aws.apigw.http.per_million", 1.0, "1M requests", "API Gateway HTTP API requests", "AWS public pricing", "high"),
  // ---- Compute
  p("aws.lambda.per_million", 0.2, "1M requests", "Lambda requests", "AWS public pricing", "high"),
  p("aws.lambda.gb_second", 0.0000166667, "GB-second", "Lambda duration (x86)", "AWS public pricing", "high"),
  p("aws.fargate.vcpu_hour", 0.04048, "vCPU-hour", "Fargate / container vCPU", "AWS public pricing", "high"),
  p("aws.fargate.gb_hour", 0.004445, "GB-hour", "Fargate / container memory", "AWS public pricing", "high"),
  p("aws.ec2.m5_xlarge.hour", 0.192, "instance-hour", "EC2 m5.xlarge on-demand (4 vCPU, 16 GiB)", "AWS public pricing", "high"),
  p("aws.emr.uplift.m5_xlarge.hour", 0.048, "instance-hour", "EMR service uplift on m5.xlarge", "AWS public pricing", "high"),
  p("aws.glue.dpu_hour", 0.44, "DPU-hour", "AWS Glue Spark job DPU", "AWS public pricing", "high"),
  p("aws.flink.kpu_hour", 0.11, "KPU-hour", "Managed Service for Apache Flink KPU (1 vCPU, 4 GB)", "AWS public pricing", "high"),
  p("databricks.jobs.dbu", 0.15, "DBU", "Databricks Jobs Compute (classic, premium tier, indicative)", "Databricks list price", "low"),
  p("databricks.sql_serverless.dbu", 0.7, "DBU", "Databricks SQL Serverless (indicative)", "Databricks list price", "low"),
  p("aws.rds.pg.r6g_large.hour", 0.225, "instance-hour", "RDS PostgreSQL db.r6g.large single-AZ (indicative)", "AWS public pricing", "medium"),
  p("aws.rds.storage.gb_month", 0.115, "GB-month", "RDS gp3 storage", "AWS public pricing", "medium"),
  p("aws.elasticache.r6g_large.hour", 0.206, "node-hour", "ElastiCache cache.r6g.large (indicative)", "AWS public pricing", "medium"),
  p("clickhouse.node_hour", 0.6, "node-hour", "ClickHouse node, 8 vCPU (self-managed or cloud, indicative)", "Engineering heuristic", "low"),
  // ---- Warehouses
  p("snowflake.credit.enterprise", 3.0, "credit", "Snowflake credit, Enterprise edition, AWS US (on-demand)", "Snowflake pricing guide", "medium"),
  p("snowflake.storage.tb_month", 23, "TB-month", "Snowflake storage (capacity pricing, US)", "Snowflake pricing guide", "medium"),
  p("bigquery.ondemand.tib", 6.25, "TiB scanned", "BigQuery on-demand analysis (US)", "GCP public pricing", "high"),
  p("bigquery.enterprise.slot_hour", 0.06, "slot-hour", "BigQuery Enterprise edition slot (pay as you go)", "GCP public pricing", "high"),
  p("bigquery.storage.active.gb_month", 0.02, "GB-month", "BigQuery active logical storage", "GCP public pricing", "high"),
  // ---- Orchestration & ELT
  p("aws.mwaa.small.hour", 0.49, "environment-hour", "Amazon MWAA small environment", "AWS public pricing", "high"),
  p("aws.mwaa.worker.hour", 0.055, "worker-hour", "Amazon MWAA additional small worker", "AWS public pricing", "medium"),
  p("dagster.plus.hour", 0.35, "deployment-hour", "Dagster+ / self-hosted Dagster control plane (indicative)", "Engineering heuristic", "low"),
  p("fivetran.mar.per_million", 500, "1M monthly active rows", "Managed ELT connector, Standard plan (very indicative)", "Vendor plan, varies by contract", "low"),
  p("reverse_etl.per_million_rows", 100, "1M synced rows", "Reverse ETL sync (very indicative)", "Vendor plan, varies by contract", "low"),
  p("llm.input.per_mtok", 3.0, "1M input tokens", "LLM API input tokens (mid-tier model, indicative)", "Engineering heuristic", "low"),
  p("llm.output.per_mtok", 15.0, "1M output tokens", "LLM API output tokens (mid-tier model, indicative)", "Engineering heuristic", "low"),
  p("pii.tokenization.per_million", 1.0, "1M records", "Tokenization / masking service compute (indicative)", "Engineering heuristic", "low"),
  // ---- Network
  p("aws.transfer.inter_az.gb", 0.02, "GB", "Inter-AZ transfer (0.01 out + 0.01 in)", "AWS public pricing", "high"),
  p("aws.transfer.inter_region.gb", 0.02, "GB", "Inter-region transfer (most US/EU pairs)", "AWS public pricing", "medium"),
  p("aws.transfer.internet.gb", 0.09, "GB", "Internet egress (first 10 TB/month)", "AWS public pricing", "high"),

  // ======================================================================== vendor products (presets)
  p("included", 0, "-", "Included in another line item of the same product", "Preflight convention", "high"),
  // ---- Streams, queues & buses
  p("aws.msk.serverless.cluster_hour", 0.75, "cluster-hour", "MSK Serverless cluster", "AWS public pricing", "medium"),
  p("aws.msk.serverless.partition_hour", 0.0015, "partition-hour", "MSK Serverless partition", "AWS public pricing", "medium"),
  p("aws.msk.serverless.gb_in", 0.1, "GB", "MSK Serverless data in", "AWS public pricing", "medium"),
  p("confluent.standard.ecku_hour", 0.75, "eCKU-hour", "Confluent Cloud Standard elastic capacity unit (indicative, varies by cloud/region/commit)", "Vendor pricing page", "low"),
  p("confluent.enterprise.ecku_hour", 2.25, "eCKU-hour", "Confluent Cloud Enterprise elastic capacity unit (indicative)", "Vendor pricing page", "low"),
  p("confluent.dedicated.cku_hour", 2.4, "CKU-hour", "Confluent Cloud Dedicated capacity unit (indicative)", "Vendor pricing page", "low"),
  p("confluent.ingress.gb", 0.05, "GB", "Confluent Cloud data in (indicative; egress not modelled)", "Vendor pricing page", "low"),
  p("confluent.storage.gb_month", 0.1, "GB-month", "Confluent Cloud storage (indicative)", "Vendor pricing page", "low"),
  p("warpstream.gib_written", 0.055, "GiB written", "WarpStream uncompressed data written (indicative); storage lives in your bucket", "Vendor pricing page", "low"),
  p("azure.eventhubs.standard.tu_hour", 0.03, "TU-hour", "Event Hubs Standard throughput unit (1 MB/s or 1,000 events/s in)", "Azure public pricing", "medium"),
  p("azure.eventhubs.standard.per_million", 0.028, "1M events", "Event Hubs Standard ingress events (64 KB units)", "Azure public pricing", "medium"),
  p("azure.servicebus.standard.per_million", 0.8, "1M operations", "Service Bus Standard messaging operations (13M-100M tier)", "Azure public pricing", "low"),
  p("self_hosted.queue.per_million", 0.02, "1M messages", "Self-hosted broker (RabbitMQ, ActiveMQ) amortised per million messages at moderate load", "Engineering heuristic", "low"),
  p("aws.sns.per_million", 0.5, "1M publishes", "SNS standard topic publishes (64 KB chunks)", "AWS public pricing", "high"),
  p("aws.eventbridge.per_million", 1.0, "1M events", "EventBridge custom events (64 KB chunks)", "AWS public pricing", "high"),
  p("azure.eventgrid.per_million", 0.6, "1M operations", "Event Grid basic operations", "Azure public pricing", "medium"),
  // ---- Compute
  p("gcp.cloudrun.vcpu_hour", 0.0864, "vCPU-hour", "Cloud Run vCPU (request-based billing, tier 1)", "GCP public pricing", "medium"),
  p("gcp.cloudrun.gib_hour", 0.009, "GiB-hour", "Cloud Run memory (request-based billing, tier 1)", "GCP public pricing", "medium"),
  p("gcp.gke_autopilot.vcpu_hour", 0.0445, "vCPU-hour", "GKE Autopilot pod vCPU (general purpose)", "GCP public pricing", "medium"),
  p("gcp.gke_autopilot.gib_hour", 0.0049225, "GiB-hour", "GKE Autopilot pod memory (general purpose)", "GCP public pricing", "medium"),
  p("azure.containerapps.vcpu_hour", 0.0864, "vCPU-hour", "Azure Container Apps consumption vCPU", "Azure public pricing", "low"),
  p("azure.containerapps.gib_hour", 0.0108, "GiB-hour", "Azure Container Apps consumption memory", "Azure public pricing", "low"),
  p("aws.lambda.arm.gb_second", 0.0000133334, "GB-second", "Lambda duration (Arm/Graviton)", "AWS public pricing", "high"),
  p("gcp.functions.per_million", 0.4, "1M invocations", "Cloud Run functions invocations", "GCP public pricing", "medium"),
  p("gcp.functions.gb_second", 0.0000145, "GB-second", "Cloud Run functions vCPU + memory per GB-second at 1 vCPU / 2 GiB (derived)", "GCP public pricing", "low"),
  p("azure.functions.per_million", 0.2, "1M executions", "Azure Functions consumption executions", "Azure public pricing", "high"),
  p("azure.functions.gb_second", 0.000016, "GB-second", "Azure Functions consumption execution time", "Azure public pricing", "high"),
  p("cloudflare.workers.per_million", 0.3, "1M requests", "Cloudflare Workers Standard requests", "Vendor pricing page", "medium"),
  p("cloudflare.workers.gb_second_equiv", 0.00016, "GB-second", "Workers CPU time ($0.02 per 1M CPU-ms) expressed per GB-second at 128 MB, assuming CPU ≈ wall time", "Vendor pricing page (derived)", "low"),
  p("confluent.flink.cfu_hour", 0.21, "CFU-hour", "Confluent Cloud for Apache Flink compute unit (indicative)", "Vendor pricing page", "low"),
  p("gcp.dataflow.slot_hour", 0.082, "worker-slot-hour", "Dataflow streaming worker: 1 vCPU + 3.75 GB (derived from vCPU/GB rates)", "GCP public pricing", "low"),
  p("aws.emr_serverless.worker_4x16.hour", 0.303, "worker-hour", "EMR Serverless worker, 4 vCPU + 16 GB (derived from vCPU/GB rates)", "AWS public pricing", "medium"),
  p("gcp.dataproc.n2_standard_4.hour", 0.204, "node-hour", "Dataproc on n2-standard-4 incl. $0.01/vCPU-hour premium", "GCP public pricing", "medium"),
  p("gcp.dataproc_serverless.executor_4dcu.hour", 0.24, "executor-hour", "Dataproc Serverless for Spark executor (4 DCU at $0.06)", "GCP public pricing", "medium"),
  p("azure.fabric.cu_hour", 0.18, "CU-hour", "Microsoft Fabric capacity unit, pay-as-you-go", "Azure public pricing", "medium"),
  p("aws.sagemaker.ml_m5_xlarge.hour", 0.23, "instance-hour", "SageMaker ml.m5.xlarge", "AWS public pricing", "medium"),
  // ---- LLMs
  p("anthropic.claude_opus_5_5.input", 4, "1M input tokens", "Claude Opus 5.5 input", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_opus_5_5.output", 20, "1M output tokens", "Claude Opus 5.5 output", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_sonnet_5_5.input", 2, "1M input tokens", "Claude Sonnet 5.5 input", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_sonnet_5_5.output", 10, "1M output tokens", "Claude Sonnet 5.5 output", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_haiku_5_5.input", 0.1, "1M input tokens", "Claude Haiku 5.5 input (prompts ≤ 100K tokens)", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_haiku_5_5.output", 0.5, "1M output tokens", "Claude Haiku 5.5 output (prompts ≤ 100K tokens)", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_fable_5_2.input", 8, "1M input tokens", "Claude Fable 5.2 input", "Anthropic pricing", "high", "2026-11"),
  p("anthropic.claude_fable_5_2.output", 40, "1M output tokens", "Claude Fable 5.2 output", "Anthropic pricing", "high", "2026-11"),
  p("selfhosted.llm.input.per_mtok", 0.2, "1M input tokens", "Self-hosted open-weights model on rented GPUs, amortised at good utilisation", "Engineering heuristic", "low"),
  p("selfhosted.llm.output.per_mtok", 0.6, "1M output tokens", "Self-hosted open-weights model on rented GPUs, amortised at good utilisation", "Engineering heuristic", "low"),
  // ---- Object storage
  p("gcp.gcs.standard.gb_month", 0.02, "GB-month", "Cloud Storage Standard (regional)", "GCP public pricing", "high"),
  p("gcp.gcs.class_a.per_1k", 0.005, "1k operations", "Cloud Storage Class A operations (writes, lists)", "GCP public pricing", "medium"),
  p("gcp.gcs.class_b.per_1k", 0.0004, "1k operations", "Cloud Storage Class B operations (reads)", "GCP public pricing", "medium"),
  p("azure.blob.hot.gb_month", 0.0184, "GB-month", "Blob Storage / ADLS Gen2 hot tier, LRS", "Azure public pricing", "medium"),
  p("azure.blob.write.per_1k", 0.0065, "1k operations", "Blob Storage / ADLS Gen2 hot write operations", "Azure public pricing", "low"),
  p("azure.blob.read.per_1k", 0.0005, "1k operations", "Blob Storage / ADLS Gen2 hot read operations", "Azure public pricing", "low"),
  p("cloudflare.r2.gb_month", 0.015, "GB-month", "Cloudflare R2 storage (no egress fees)", "Vendor pricing page", "high"),
  p("cloudflare.r2.class_a.per_1k", 0.0045, "1k operations", "Cloudflare R2 Class A operations", "Vendor pricing page", "high"),
  p("cloudflare.r2.class_b.per_1k", 0.00036, "1k operations", "Cloudflare R2 Class B operations", "Vendor pricing page", "high"),
  p("backblaze.b2.gb_month", 0.006, "GB-month", "Backblaze B2 storage", "Vendor pricing page", "medium"),
  p("selfhosted.object.gb_month", 0.008, "GB-month", "Self-hosted object storage on dense HDD servers, amortised (MinIO, Ceph)", "Engineering heuristic", "low"),
  p("aws.s3_express.gb_month", 0.11, "GB-month", "S3 Express One Zone storage", "AWS public pricing", "low"),
  p("aws.s3_express.put.per_1k", 0.00113, "1k requests", "S3 Express One Zone PUT requests", "AWS public pricing", "low"),
  p("aws.s3_tables.gb_month", 0.0265, "GB-month", "S3 Tables storage (managed Iceberg)", "AWS public pricing", "medium"),
  // ---- Operational databases & caches
  p("aws.aurora.pg.r6g_large.hour", 0.26, "instance-hour", "Aurora PostgreSQL db.r6g.large (standard)", "AWS public pricing", "medium"),
  p("aws.aurora.storage.gb_month", 0.1, "GB-month", "Aurora standard storage", "AWS public pricing", "medium"),
  p("gcp.cloudsql.pg.2vcpu_16gb.hour", 0.195, "instance-hour", "Cloud SQL for PostgreSQL Enterprise, 2 vCPU + 16 GB (derived)", "GCP public pricing", "low"),
  p("gcp.cloudsql.storage.gb_month", 0.17, "GB-month", "Cloud SQL SSD storage", "GCP public pricing", "medium"),
  p("gcp.alloydb.2vcpu_16gb.hour", 0.311, "instance-hour", "AlloyDB for PostgreSQL, 2 vCPU + 16 GB (derived)", "GCP public pricing", "low"),
  p("azure.pg_flexible.e2ds_v5.hour", 0.2, "instance-hour", "Azure Database for PostgreSQL flexible server, memory optimized 2 vCore (indicative)", "Azure public pricing", "low"),
  p("neon.compute.2cu.hour", 0.28, "instance-hour", "Neon serverless Postgres, 2 compute units (indicative)", "Vendor pricing page", "low"),
  p("supabase.compute.large.hour", 0.15, "instance-hour", "Supabase Large compute add-on (indicative)", "Vendor pricing page", "low"),
  p("aws.memorydb.r6g_large.hour", 0.311, "node-hour", "MemoryDB db.r6g.large (indicative)", "AWS public pricing", "low"),
  // ---- NoSQL
  p("aws.dynamodb.ondemand.wru.per_million", 0.625, "1M write request units", "DynamoDB on-demand writes (1 KB units, after the late-2024 price cut)", "AWS public pricing", "medium"),
  p("aws.dynamodb.provisioned.wcu_hour", 0.00065, "WCU-hour", "DynamoDB provisioned write capacity unit", "AWS public pricing", "high"),
  p("aws.dynamodb.storage.gb_month", 0.25, "GB-month", "DynamoDB Standard table storage", "AWS public pricing", "high"),
  p("aws.keyspaces.ondemand.wru.per_million", 0.75, "1M write request units", "Amazon Keyspaces on-demand writes (indicative)", "AWS public pricing", "low"),
  p("aws.documentdb.r6g_large.hour", 0.277, "instance-hour", "DocumentDB db.r6g.large (indicative)", "AWS public pricing", "low"),
  p("aws.ec2.i4i_xlarge.hour", 0.343, "instance-hour", "EC2 i4i.xlarge (4 vCPU, 32 GiB, NVMe), typical self-managed Cassandra/ScyllaDB/Redpanda node", "AWS public pricing", "medium"),
  p("gcp.bigtable.node_hour", 0.65, "node-hour", "Bigtable node (SSD)", "GCP public pricing", "medium"),
  p("azure.cosmos.provisioned.ru_hour", 0.00008, "RU/s-hour", "Cosmos DB provisioned throughput ($0.008 per 100 RU/s-hour)", "Azure public pricing", "medium"),
  p("azure.cosmos.serverless.per_million_ru", 0.25, "1M RU", "Cosmos DB serverless request units", "Azure public pricing", "medium"),
  p("azure.cosmos.storage.gb_month", 0.25, "GB-month", "Cosmos DB transactional storage", "Azure public pricing", "high"),
  p("gcp.firestore.writes.per_million", 1.8, "1M writes", "Firestore document writes ($0.18 per 100k)", "GCP public pricing", "low"),
  p("gcp.firestore.storage.gb_month", 0.18, "GB-month", "Firestore stored data", "GCP public pricing", "low"),
  p("mongodb.atlas.m30.hour", 0.54, "cluster-hour", "MongoDB Atlas M30 dedicated cluster on AWS (indicative)", "Vendor pricing page", "low"),
  // ---- Search, logs & vectors
  p("aws.opensearch.r6g_large.hour", 0.167, "node-hour", "OpenSearch Service r6g.large.search data node", "AWS public pricing", "medium"),
  p("aws.opensearch_serverless.ocu_hour", 0.24, "OCU-hour", "OpenSearch Serverless capacity unit (indexing or search)", "AWS public pricing", "high"),
  p("elastic.cloud.node_hour", 0.5, "node-hour", "Elastic Cloud hot-tier node, ~16 GB RAM (indicative)", "Vendor pricing page", "low"),
  p("search.saas.ingest.gb", 0.5, "GB", "Managed log analytics ingest incl. short retention (indicative)", "Engineering heuristic", "low"),
  p("datadog.logs.ingest.gb", 0.1, "GB", "Datadog log ingestion", "Vendor pricing page", "medium"),
  p("datadog.logs.index.per_million", 1.7, "1M events", "Datadog log indexing, 15-day retention", "Vendor pricing page", "medium"),
  p("grafana.cloud.logs.gb", 0.5, "GB", "Grafana Cloud Logs ingest incl. 30-day retention", "Vendor pricing page", "medium"),
  p("pinecone.serverless.write_unit.per_million", 4, "1M write units", "Pinecone serverless write units, Standard plan (indicative)", "Vendor pricing page", "low"),
  p("pinecone.serverless.storage.gb_month", 0.33, "GB-month", "Pinecone serverless storage (indicative)", "Vendor pricing page", "low"),
  p("vector.node_hour", 0.25, "node-hour", "Managed vector database node, ~8 GB RAM class (indicative)", "Engineering heuristic", "low"),
  // ---- Warehouses & query engines
  p("snowflake.credit.standard", 2.0, "credit", "Snowflake credit, Standard edition, AWS US (on-demand)", "Snowflake pricing guide", "medium"),
  p("snowflake.credit.business_critical", 4.0, "credit", "Snowflake credit, Business Critical edition, AWS US (on-demand)", "Snowflake pricing guide", "medium"),
  p("bigquery.standard.slot_hour", 0.04, "slot-hour", "BigQuery Standard edition slot (pay as you go)", "GCP public pricing", "high"),
  p("bigquery.enterprise_plus.slot_hour", 0.1, "slot-hour", "BigQuery Enterprise Plus edition slot (pay as you go)", "GCP public pricing", "high"),
  p("databricks.sql_pro.dbu", 0.55, "DBU", "Databricks SQL Pro (indicative)", "Databricks list price", "low"),
  p("databricks.sql_classic.dbu", 0.22, "DBU", "Databricks SQL Classic (indicative)", "Databricks list price", "low"),
  p("aws.athena.tib", 5.5, "TiB scanned", "Athena SQL ($5.00 per TB scanned, expressed per TiB)", "AWS public pricing", "high"),
  p("azure.synapse.serverless.tib", 5.5, "TiB processed", "Synapse serverless SQL ($5 per TB processed, expressed per TiB)", "Azure public pricing", "medium"),
  p("aws.redshift_serverless.rpu_hour", 0.375, "RPU-hour", "Redshift Serverless capacity (60 s minimum)", "AWS public pricing", "medium"),
  p("aws.redshift.ra3_xlplus.hour", 1.086, "node-hour", "Redshift ra3.xlplus node, on-demand", "AWS public pricing", "medium"),
  p("aws.redshift.ra3_4xlarge.hour", 3.26, "node-hour", "Redshift ra3.4xlarge node, on-demand", "AWS public pricing", "medium"),
  p("aws.ec2.r6i_2xlarge.hour", 0.504, "instance-hour", "EC2 r6i.2xlarge (8 vCPU, 64 GiB), typical self-managed Trino/Dremio worker", "AWS public pricing", "high"),
  // ---- Orchestration & ELT
  p("gcp.composer.small.hour", 0.45, "environment-hour", "Cloud Composer small environment incl. default workers (indicative)", "GCP public pricing", "low"),
  p("astronomer.deployment.hour", 0.6, "deployment-hour", "Astronomer hosted deployment with a small worker queue (indicative)", "Vendor pricing page", "low"),
  p("elt.rows.per_million", 15, "1M synced rows", "Per-row ELT (Airbyte Cloud API sources, indicative)", "Vendor pricing page", "low"),
  p("gcp.datastream.gb", 2.0, "GB processed", "Datastream CDC data processed (first tier)", "GCP public pricing", "medium"),
  // ---- BI, delivery, privacy
  p("tableau.viewer.user_month", 15, "user-month", "Tableau Cloud Viewer seat", "Vendor pricing page", "medium"),
  p("powerbi.pro.user_month", 14, "user-month", "Power BI Pro seat", "Vendor pricing page", "medium"),
  p("quicksight.reader.user_month", 3, "user-month", "Amazon QuickSight Reader (indicative)", "AWS public pricing", "low"),
  p("aws.ses.per_message", 0.0001, "message", "Amazon SES outbound email ($0.10 per 1,000)", "AWS public pricing", "high"),
  p("aws.sns.push.per_message", 0.0000005, "message", "SNS mobile push notification ($0.50 per million)", "AWS public pricing", "high"),
  p("twilio.sms.us.per_message", 0.0083, "message", "Twilio SMS to US numbers (indicative, carrier fees extra)", "Vendor pricing page", "low"),
  p("aws.kms.per_million", 3.0, "1M requests", "AWS KMS cryptographic requests ($0.03 per 10,000); data-key caching lowers this a lot", "AWS public pricing", "high"),
  p("aws.ebs.gp3.gb_month", 0.08, "GB-month", "EBS gp3 volume storage (self-managed brokers and databases)", "AWS public pricing", "high"),
  p("aws.ec2.r6g_large.hour", 0.1008, "instance-hour", "EC2 r6g.large (2 vCPU, 16 GiB), typical self-managed search/database node", "AWS public pricing", "high"),
  p("confluent.storage.gb_month_replicated", 0.0333, "GB-month", "Confluent Cloud storage per replicated GB (Confluent bills logical bytes; Preflight counts RF copies, so $0.10/3)", "Vendor pricing page (derived)", "low"),
  p("warpstream.storage.gb_month_replicated", 0.00767, "GB-month", "S3 Standard per replicated GB (WarpStream keeps one copy in your bucket; Preflight counts RF copies, so $0.023/3)", "AWS public pricing (derived)", "medium"),
  p("databricks.jobs.m5_xlarge.hour", 0.2955, "executor-hour", "Databricks classic Jobs on m5.xlarge: EC2 + 0.69 DBU/h (derived, indicative)", "Databricks list price (derived)", "low"),
  p("azure.stream_analytics.su_hour", 0.11, "SU-hour", "Azure Stream Analytics streaming unit", "Azure public pricing", "medium"),
  p("gcp.spanner.node_hour", 0.9, "node-hour", "Spanner regional node (Standard edition)", "GCP public pricing", "medium"),
  p("aws.cloudwatch.logs.ingest.gb", 0.5, "GB", "CloudWatch Logs standard ingestion", "AWS public pricing", "high"),
  p("gcp.logging.ingest.gib", 0.5, "GiB", "Cloud Logging ingestion (incl. 30-day retention)", "GCP public pricing", "high"),
  p("azure.loganalytics.gb", 2.3, "GB", "Azure Monitor Log Analytics analytics logs, pay-as-you-go", "Azure public pricing", "medium"),
  p("gcp.dlp.inspect.gb", 1.0, "GB inspected", "Sensitive Data Protection (DLP) content inspection (indicative)", "GCP public pricing", "low"),
  // ---- Self-hosting: labour, load balancers, CDN, backups, S3-compatible destinations
  p("labour.hour", 0, "hour", "Ops labour per hour (0 = not counted; set settings.labourRate to include hands-on work in the TCO)", "Preflight convention", "high", NOV26),
  p("hetzner.lb11.month", eurUsd(7.49), "LB-month", "Hetzner Load Balancer LB11 (5 services, 25 targets)", "hetzner.com/cloud/load-balancer (EUR 7.49)", "medium", NOV26),
  p("hetzner.lb21.month", eurUsd(21.49), "LB-month", "Hetzner Load Balancer LB21 (15 services, 75 targets)", "hetzner.com/cloud/load-balancer (EUR 21.49)", "medium", NOV26),
  p("hetzner.lb31.month", eurUsd(42.99), "LB-month", "Hetzner Load Balancer LB31 (30 services, 150 targets)", "hetzner.com/cloud/load-balancer (EUR 42.99)", "medium", NOV26),
  p("digitalocean.lb.month", 12, "LB-month", "DigitalOcean Load Balancer, one node", "DigitalOcean public pricing (2025)", "low"),
  p("aws.alb.month", 0.0225 * 730, "LB-month", "Application Load Balancer hours (LCUs billed per GB)", "AWS public pricing", "high"),
  p("aws.alb.lcu.gb", 0.008, "GB", "ALB processed bytes, ~1 LCU per GB-hour equivalent (indicative)", "AWS public pricing", "low"),
  p("gcp.lb.month", 0.025 * 730, "LB-month", "Cloud Load Balancing forwarding rule", "GCP public pricing", "medium"),
  p("gcp.lb.gb", 0.008, "GB", "Cloud Load Balancing data processed", "GCP public pricing", "medium"),
  p("cdn.delivery.gb", 0.085, "GB", "CDN delivery (CloudFront, first 10 TB, NA/EU)", "AWS public pricing", "high"),
  p("cdn.requests.per_10k", 0.01, "10k requests", "CDN HTTPS requests (CloudFront)", "AWS public pricing", "high"),
  p("cloudflare.cdn.gb", 0, "GB", "Cloudflare CDN bandwidth (unmetered on all plans)", "Cloudflare plans", "high"),
  p("bunny.cdn.gb", 0.01, "GB", "Bunny CDN standard network, Europe & North America", "bunny.net pricing (2025)", "medium"),
  p("fastly.cdn.gb", 0.12, "GB", "Fastly bandwidth, NA/EU (indicative)", "Fastly pricing (2025)", "low"),
  p("gcp.cdn.gb", 0.08, "GB", "Cloud CDN cache egress, first 10 TB", "GCP public pricing", "medium"),
  p("azure.frontdoor.gb", 0.083, "GB", "Azure Front Door data transfer out, first 10 TB (indicative)", "Azure public pricing", "low"),
  p("backup.storage.gb_month", 0.006, "GB-month", "Offsite backup storage (Backblaze B2-class object storage)", "Backblaze B2 public pricing", "high"),
  p("hetzner.storage_box.gb_month", eurUsd(3.2) / 1000, "GB-month", "Hetzner Storage Box (EUR 3.20 per TB tier; sold in 1/5/10/20 TB)", "hetzner.com/storage/storage-box", "medium", NOV26),
  p("hetzner.object_storage.gb_month", eurUsd(5.99) / 1000, "GB-month", "Hetzner Object Storage (EUR 5.99/month per TB incl. 1 TB egress, indicative)", "Hetzner Object Storage pricing (2025)", "low"),
  p("wasabi.gb_month", 0.0069, "GB-month", "Wasabi hot cloud storage (no egress fees, 1 TB minimum, 90-day minimum retention)", "wasabi.com pricing", "medium"),
  p("digitalocean.spaces.gb_month", 0.02, "GB-month", "DigitalOcean Spaces beyond the 250 GB bundle", "DigitalOcean public pricing (2025)", "medium"),
  p("scaleway.object.gb_month", 0.0146, "GB-month", "Scaleway Object Storage, multi-AZ standard (EUR 0.0146)", "Scaleway pricing (2025)", "low"),
  ...hostPriceEntries(),
];

function p(key: string, usd: number, unit: string, description: string, source: string, confidence: Confidence, asOf = AS_OF): PriceEntry {
  return { key, usd, unit, description, source, asOf, confidence };
}

export const PRICE_BOOK: ReadonlyMap<string, PriceEntry> = new Map(ENTRIES.map((e) => [e.key, e]));

export type PriceOverrides = Record<string, number>;

/** Looks up a price in USD, honouring spec-level overrides. Throws on unknown keys (typos must not become $0). */
export function priceOf(key: string, overrides?: PriceOverrides): number {
  if (overrides && key in overrides) return overrides[key];
  const entry = PRICE_BOOK.get(key);
  if (!entry) throw new Error(`Unknown price key "${key}"`);
  return entry.usd;
}

export function listPrices(): PriceEntry[] {
  return [...ENTRIES];
}

export const HOURS_PER_MONTH = 730;
export const SECONDS_PER_MONTH = HOURS_PER_MONTH * 3600;
