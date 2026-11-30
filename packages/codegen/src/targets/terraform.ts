import { formatDuration, type ResolvedComponent } from "@preflight/core";
import { block, raw, renderAll, tfName, type HclBlock } from "../hcl";
import { byType, downstreamOf, header, kafkaPartitions, kinesisShards, lambdaConcurrency, num, SNOWFLAKE_SIZES, str, upstreamOf, type GenContext } from "../sizing";

/** Components whose product the generators below actually provision (base types, or presets flagged terraform). */
const managed = (c: ResolvedComponent) => !c.preset || c.preset.terraform === true;

export function terraform(full: GenContext): Record<string, string> {
  // Products modelled on an AWS base type (Event Hubs on Kinesis, Confluent on Kafka...) must not become AWS resources.
  const ctx: GenContext = { ...full, arch: { ...full.arch, components: full.arch.components.filter(managed) } };
  const blocks: HclBlock[] = [];
  const vars: HclBlock[] = [];
  const outputs: HclBlock[] = [];
  const notes: string[] = [];
  const v = (name: string, type: string, description: string, def?: unknown) =>
    vars.push(block("variable", [name], { type: raw(type), description, ...(def !== undefined ? { default: def as never } : {}) }));
  const p = ctx.prefix;
  const usesSnowflake = byType(ctx, "warehouse.snowflake").length > 0;
  const usesGoogle = byType(ctx, "stream.pubsub", "warehouse.bigquery").length > 0;

  v("name_prefix", "string", "Prefix for every resource name", p);
  v("region", "string", "AWS region", ctx.arch.settings.region.startsWith("eu-") || ctx.arch.settings.region.startsWith("us-") || ctx.arch.settings.region.startsWith("ap-") ? ctx.arch.settings.region : "us-east-1");
  v("subnet_ids", "list(string)", "Private subnets (one per AZ) for brokers, databases and functions");
  v("security_group_ids", "list(string)", "Security groups for data-plane resources");

  const tf = block("terraform", [], { required_version: ">= 1.6" }, [
    block("required_providers", [], {
      aws: { source: "hashicorp/aws", version: ">= 5.40" },
      ...(usesSnowflake ? { snowflake: { source: "snowflakedb/snowflake", version: ">= 1.0" } } : {}),
      ...(usesGoogle ? { google: { source: "hashicorp/google", version: ">= 5.0" } } : {}),
    }),
  ]);
  const providers: HclBlock[] = [block("provider", ["aws"], { region: raw("var.region") })];
  if (usesGoogle) {
    v("gcp_project", "string", "GCP project id");
    providers.push(block("provider", ["google"], { project: raw("var.gcp_project"), region: ctx.arch.settings.region }));
  }
  if (usesSnowflake) providers.push(block("provider", ["snowflake"], {}, [], "Configure credentials via SNOWFLAKE_* environment variables"));

  const name = (id: string) => raw(`"\${var.name_prefix}-${id.replace(/_/g, "-")}"`);
  const needRole = new Set<string>();

  for (const c of ctx.arch.components) {
    const id = tfName(c.id);
    const pr = c.params;
    switch (c.typeId) {
      case "stream.kafka": {
        const brokersRaw = Math.max(3, num(pr, "brokers", 3));
        const brokers = Math.ceil(brokersRaw / 3) * 3;
        const n = ctx.avg.byId.get(c.id)!;
        const retention = num(pr, "retention", 3 * 86400);
        const storagePerBroker = Math.max(100, Math.ceil(((n.bytesIn * retention * num(pr, "replication", 3)) / brokers / 1e9) * 1.3));
        const part = kafkaPartitions(ctx, c);
        blocks.push(
          block(
            "resource",
            ["aws_msk_cluster", id],
            { cluster_name: name(c.id), kafka_version: "3.7.x", number_of_broker_nodes: brokers },
            [
              block("broker_node_group_info", [], { instance_type: "kafka.m5.large", client_subnets: raw("var.subnet_ids"), security_groups: raw("var.security_group_ids") }, [
                block("storage_info", [], {}, [block("ebs_storage_info", [], { volume_size: storagePerBroker })]),
              ]),
              block("encryption_info", [], {}, [block("encryption_in_transit", [], { client_broker: "TLS", in_cluster: true })]),
            ],
            `${c.label}: ${brokers} brokers (multiple of 3 AZs), ${storagePerBroker} GB per broker for ${formatDuration(retention)} retention × RF ${num(pr, "replication", 3)} (+30%).\nTopic: ${part.partitions} partitions (${part.why}) — see kafka/topics.yaml.`,
          ),
        );
        outputs.push(block("output", [`${id}_bootstrap_brokers`], { value: raw(`aws_msk_cluster.${id}.bootstrap_brokers_tls`) }));
        break;
      }
      case "stream.kinesis": {
        const onDemand = str(pr, "mode", "provisioned") === "on_demand";
        const sh = kinesisShards(ctx, c);
        blocks.push(
          block(
            "resource",
            ["aws_kinesis_stream", id],
            {
              name: name(c.id),
              shard_count: onDemand ? undefined : sh.shards,
              retention_period: Math.max(24, Math.round(num(pr, "retention", 86400) / 3600)),
              encryption_type: "KMS",
              kms_key_id: "alias/aws/kinesis",
            },
            [block("stream_mode_details", [], { stream_mode: onDemand ? "ON_DEMAND" : "PROVISIONED" })],
            `${c.label}: ${onDemand ? "on-demand" : `${sh.shards} shards — ${sh.why}`}`,
          ),
        );
        if (str(pr, "fanOut", "shared") === "enhanced") {
          for (const d of downstreamOf(ctx, c.id).filter(managed)) {
            blocks.push(block("resource", ["aws_kinesis_stream_consumer", `${id}_${tfName(d.id)}`], { name: `${d.id}`, stream_arn: raw(`aws_kinesis_stream.${id}.arn`) }, [], `Enhanced fan-out consumer for ${d.label} (dedicated 2 MB/s per shard)`));
          }
        }
        break;
      }
      case "queue.sqs":
        blocks.push(
          block("resource", ["aws_sqs_queue", id], {
            name: raw(`"\${var.name_prefix}-${c.id.replace(/_/g, "-")}${pr.fifo ? ".fifo" : ""}"`),
            fifo_queue: pr.fifo ? true : undefined,
            message_retention_seconds: Math.min(1209600, Math.max(60, Math.round(num(pr, "retention", 345600)))),
            visibility_timeout_seconds: 300,
            sqs_managed_sse_enabled: true,
          }, [], c.label),
        );
        break;
      case "stream.pubsub":
        blocks.push(block("resource", ["google_pubsub_topic", id], { name: name(c.id), message_retention_duration: `${Math.round(num(pr, "retention", 604800))}s` }, [], c.label));
        for (const d of downstreamOf(ctx, c.id).filter(managed)) {
          blocks.push(block("resource", ["google_pubsub_subscription", `${id}_${tfName(d.id)}`], { name: `${c.id}-${d.id}`, topic: raw(`google_pubsub_topic.${id}.id`), ack_deadline_seconds: 60 }));
        }
        break;
      case "compute.lambda": {
        needRole.add("lambda");
        const conc = lambdaConcurrency(ctx, c);
        const mem = Math.round(num(pr, "memory", 1024e6) / 1e6);
        blocks.push(
          block(
            "resource",
            ["aws_lambda_function", id],
            {
              function_name: name(c.id),
              role: raw("var.lambda_role_arn"),
              runtime: "python3.12",
              handler: "handler.main",
              filename: `build/${c.id}.zip`,
              memory_size: mem,
              timeout: Math.max(3, Math.min(900, Math.ceil(num(pr, "timeout", 0) || (num(pr, "duration", 0.12) + num(pr, "perRecordTime", 0.002) * num(pr, "batchSize", 100)) * 10))),
              reserved_concurrent_executions: conc.concurrency,
            },
            [],
            `${c.label}: reserved concurrency ${conc.concurrency} (${conc.why})`,
          ),
        );
        const dlq = downstreamOf(ctx, c.id, "errors").filter(managed).find((d) => d.typeId === "queue.sqs");
        for (const up of upstreamOf(ctx, c.id).filter(managed)) {
          const arn = up.typeId === "stream.kinesis" ? `aws_kinesis_stream.${tfName(up.id)}.arn` : up.typeId === "queue.sqs" ? `aws_sqs_queue.${tfName(up.id)}.arn` : up.typeId === "stream.kafka" ? `aws_msk_cluster.${tfName(up.id)}.arn` : undefined;
          if (!arn) continue;
          const isStream = up.typeId !== "queue.sqs";
          blocks.push(
            block(
              "resource",
              ["aws_lambda_event_source_mapping", `${id}_from_${tfName(up.id)}`],
              {
                event_source_arn: raw(arn),
                function_name: raw(`aws_lambda_function.${id}.arn`),
                batch_size: Math.max(1, num(pr, "batchSize", 100)),
                maximum_batching_window_in_seconds: Math.round(num(pr, "batchWindow", 0)) || undefined,
                starting_position: isStream ? "LATEST" : undefined,
                parallelization_factor: up.typeId === "stream.kinesis" ? Math.max(1, num(pr, "parallelizationFactor", 1)) : undefined,
                function_response_types: ["ReportBatchItemFailures"],
                topics: up.typeId === "stream.kafka" ? [up.id] : undefined,
              },
              dlq && isStream ? [block("destination_config", [], {}, [block("on_failure", [], { destination_arn: raw(`aws_sqs_queue.${tfName(dlq.id)}.arn`) })])] : [],
            ),
          );
        }
        break;
      }
      case "compute.flink": {
        if (str(pr, "platform", "managed") !== "managed") {
          notes.push(`${c.id}: self-hosted Flink — see k8s/ for the FlinkDeployment.`);
          break;
        }
        needRole.add("flink");
        const par = Math.max(1, num(pr, "parallelism", 8));
        blocks.push(
          block(
            "resource",
            ["aws_kinesisanalyticsv2_application", id],
            { name: name(c.id), runtime_environment: "FLINK-1_20", service_execution_role: raw("var.flink_role_arn") },
            [
              block("application_configuration", [], {}, [
                block("application_code_configuration", [], { code_content_type: "ZIPFILE" }, [
                  block("code_content", [], {}, [block("s3_content_location", [], { bucket_arn: raw("var.artifacts_bucket_arn"), file_key: `flink/${c.id}.jar` })]),
                ]),
                block("flink_application_configuration", [], {}, [
                  block("checkpoint_configuration", [], { configuration_type: "CUSTOM", checkpointing_enabled: true, checkpoint_interval: Math.round(num(pr, "checkpointInterval", 60) * 1000), min_pause_between_checkpoints: 5000 }),
                  block("parallelism_configuration", [], { configuration_type: "CUSTOM", parallelism: par, parallelism_per_kpu: 1, auto_scaling_enabled: !!pr.autoscale }),
                  block("monitoring_configuration", [], { configuration_type: "CUSTOM", log_level: "WARN", metrics_level: "TASK" }),
                ]),
              ]),
            ],
            `${c.label}: parallelism ${par} (${par + 1} KPU incl. orchestration). Checkpoint every ${formatDuration(num(pr, "checkpointInterval", 60))}.`,
          ),
        );
        break;
      }
      case "ingest.firehose": {
        const up = upstreamOf(ctx, c.id).filter(managed)[0];
        const dest = downstreamOf(ctx, c.id).filter(managed)[0];
        const bucket = dest && (dest.typeId === "storage.s3" || dest.typeId === "storage.iceberg") ? `aws_s3_bucket.${tfName(dest.id)}.arn` : "var.firehose_destination_bucket_arn";
        needRole.add("firehose");
        const children: HclBlock[] = [];
        if (up?.typeId === "stream.kinesis") children.push(block("kinesis_source_configuration", [], { kinesis_stream_arn: raw(`aws_kinesis_stream.${tfName(up.id)}.arn`), role_arn: raw("var.firehose_role_arn") }));
        if (up?.typeId === "stream.kafka") children.push(block("msk_source_configuration", [], { msk_cluster_arn: raw(`aws_msk_cluster.${tfName(up.id)}.arn`), topic_name: up.id }, [block("authentication_configuration", [], { connectivity: "PRIVATE", role_arn: raw("var.firehose_role_arn") })]));
        children.push(
          block("extended_s3_configuration", [], {
            role_arn: raw("var.firehose_role_arn"),
            bucket_arn: raw(bucket),
            buffering_interval: Math.max(0, Math.min(900, Math.round(num(pr, "bufferInterval", 60)))),
            buffering_size: Math.max(1, Math.min(128, Math.round(num(pr, "bufferSize", 64e6) / 1e6))),
            compression_format: "GZIP",
            prefix: `${c.id}/!{timestamp:yyyy/MM/dd/HH}/`,
            error_output_prefix: `${c.id}-errors/!{firehose:error-output-type}/`,
          }),
        );
        blocks.push(block("resource", ["aws_kinesis_firehose_delivery_stream", id], { name: name(c.id), destination: "extended_s3" }, children, `${c.label}: buffers ${formatDuration(num(pr, "bufferInterval", 60))} / ${Math.round(num(pr, "bufferSize", 64e6) / 1e6)} MB`));
        break;
      }
      case "storage.s3":
      case "storage.iceberg": {
        blocks.push(block("resource", ["aws_s3_bucket", id], { bucket: name(c.id), force_destroy: false }, [], c.label));
        blocks.push(block("resource", ["aws_s3_bucket_public_access_block", id], { bucket: raw(`aws_s3_bucket.${id}.id`), block_public_acls: true, block_public_policy: true, ignore_public_acls: true, restrict_public_buckets: true }));
        blocks.push(block("resource", ["aws_s3_bucket_server_side_encryption_configuration", id], { bucket: raw(`aws_s3_bucket.${id}.id`) }, [block("rule", [], {}, [block("apply_server_side_encryption_by_default", [], { sse_algorithm: "aws:kms" })])]));
        const retention = num(pr, "retention", 0);
        if (retention > 0 || c.typeId === "storage.iceberg") {
          const rules: HclBlock[] = [];
          if (retention > 0) rules.push(block("rule", [], { id: "expire", status: "Enabled" }, [block("filter", [], {}), block("expiration", [], { days: Math.max(1, Math.round(retention / 86400)) })], `Retention ${formatDuration(retention)} (data protection / storage limitation)`));
          rules.push(block("rule", [], { id: "abort-multipart", status: "Enabled" }, [block("filter", [], {}), block("abort_incomplete_multipart_upload", [], { days_after_initiation: 2 })]));
          blocks.push(block("resource", ["aws_s3_bucket_lifecycle_configuration", id], { bucket: raw(`aws_s3_bucket.${id}.id`) }, rules));
        }
        if (c.typeId === "storage.iceberg") {
          blocks.push(block("resource", ["aws_glue_catalog_database", id], { name: c.id.replace(/-/g, "_"), location_uri: raw(`"s3://\${aws_s3_bucket.${id}.bucket}/"`) }, [], `Iceberg catalog database. Compaction ${pr.compaction ? "enabled (schedule rewrite_data_files)" : "DISABLED — enable it to avoid small files"}.`));
        }
        break;
      }
      case "storage.postgres": {
        const cls = `db.${str(pr, "instanceClass", "r6g.large")}`;
        blocks.push(
          block("resource", ["aws_db_instance", id], {
            identifier: name(c.id),
            engine: "postgres",
            engine_version: "16",
            instance_class: cls,
            allocated_storage: Math.max(20, Math.round(num(pr, "storageGb", 200))),
            storage_type: "gp3",
            multi_az: !!pr.multiAz,
            storage_encrypted: true,
            username: "preflight_admin",
            manage_master_user_password: true,
            backup_retention_period: 7,
            deletion_protection: true,
            db_subnet_group_name: raw("var.db_subnet_group_name"),
            vpc_security_group_ids: raw("var.security_group_ids"),
            skip_final_snapshot: false,
            final_snapshot_identifier: raw(`"\${var.name_prefix}-${c.id.replace(/_/g, "-")}-final"`),
          }, [], `${c.label}: ${cls}${pr.multiAz ? " Multi-AZ" : " (single AZ: consider multi_az = true)"}`),
        );
        for (let i = 1; i <= num(pr, "readReplicas", 0); i++) {
          blocks.push(block("resource", ["aws_db_instance", `${id}_replica_${i}`], { identifier: raw(`"\${var.name_prefix}-${c.id.replace(/_/g, "-")}-replica-${i}"`), replicate_source_db: raw(`aws_db_instance.${id}.identifier`), instance_class: cls, skip_final_snapshot: true }));
        }
        break;
      }
      case "storage.redis":
        blocks.push(
          block("resource", ["aws_elasticache_replication_group", id], {
            replication_group_id: name(c.id),
            description: c.label,
            engine: "valkey",
            node_type: "cache.r6g.large",
            num_node_groups: Math.max(1, num(pr, "nodes", 2)),
            replicas_per_node_group: Math.max(0, num(pr, "replicasPerShard", 1)),
            automatic_failover_enabled: num(pr, "replicasPerShard", 1) > 0,
            transit_encryption_enabled: true,
            at_rest_encryption_enabled: true,
            subnet_group_name: raw("var.cache_subnet_group_name"),
            security_group_ids: raw("var.security_group_ids"),
          }),
        );
        break;
      case "ingest.gateway":
        blocks.push(block("resource", ["aws_apigatewayv2_api", id], { name: name(c.id), protocol_type: "HTTP" }, [], c.label));
        blocks.push(
          block("resource", ["aws_apigatewayv2_stage", id], { api_id: raw(`aws_apigatewayv2_api.${id}.id`), name: "$default", auto_deploy: true }, [
            block("default_route_settings", [], { throttling_rate_limit: Math.round(num(pr, "throttleRate", 10000)), throttling_burst_limit: Math.round(num(pr, "throttleRate", 10000) / 2) }),
          ], `Throttle ${Math.round(num(pr, "throttleRate", 10000))} req/s; clients batch ${num(pr, "eventsPerRequest", 1)} event(s) per request`),
        );
        break;
      case "warehouse.snowflake": {
        const size = SNOWFLAKE_SIZES[str(pr, "size", "M")] ?? "MEDIUM";
        blocks.push(
          block("resource", ["snowflake_warehouse", id], {
            name: c.id.toUpperCase(),
            warehouse_size: size,
            auto_suspend: Math.max(60, Math.round(num(pr, "autoSuspend", 600))),
            auto_resume: "true",
            initially_suspended: true,
            min_cluster_count: Math.max(1, num(pr, "minClusters", 1)),
            max_cluster_count: Math.max(1, num(pr, "maxClusters", 1)),
            scaling_policy: "STANDARD",
            max_concurrency_level: Math.max(1, num(pr, "maxConcurrency", 8)),
          }, [], `${c.label}: ${size}, auto-suspend ${formatDuration(num(pr, "autoSuspend", 600))}`),
        );
        break;
      }
      case "warehouse.bigquery":
        if (str(pr, "pricing", "on_demand") === "editions") {
          blocks.push(
            block("resource", ["google_bigquery_reservation", id], { name: c.id.replace(/_/g, "-"), location: "EU", slot_capacity: Math.round(num(pr, "baselineSlots", 0)), edition: "ENTERPRISE", ignore_idle_slots: false }, [block("autoscale", [], { max_slots: Math.round(num(pr, "maxSlots", 200)) })], c.label),
          );
        } else notes.push(`${c.id}: BigQuery on-demand needs no infrastructure (set custom quotas per project to cap scan costs).`);
        break;
      case "orchestrator.airflow":
        if (str(pr, "platform", "mwaa") === "mwaa") {
          blocks.push(
            block("resource", ["aws_mwaa_environment", id], {
              name: name(c.id),
              airflow_version: "2.10.3",
              environment_class: "mw1.small",
              max_workers: Math.max(1, num(pr, "workers", 2)),
              dag_s3_path: "dags/",
              source_bucket_arn: raw("var.artifacts_bucket_arn"),
              execution_role_arn: raw("var.mwaa_role_arn"),
              airflow_configuration_options: { "core.parallelism": String(Math.max(1, num(pr, "slots", 32))) },
            }, [block("network_configuration", [], { security_group_ids: raw("var.security_group_ids"), subnet_ids: raw("slice(var.subnet_ids, 0, 2)") })], `${c.label}: ${num(pr, "slots", 32)} task slots`),
          );
        }
        break;
      default:
        break;
    }
  }
  if (needRole.has("lambda")) v("lambda_role_arn", "string", "Execution role for Lambda functions");
  if (needRole.has("flink")) v("flink_role_arn", "string", "Service execution role for Managed Flink");
  if (needRole.has("firehose")) v("firehose_role_arn", "string", "Role Firehose assumes to read sources and write S3");
  if (byType(ctx, "compute.flink", "orchestrator.airflow").length) v("artifacts_bucket_arn", "string", "Bucket holding job artifacts and DAGs");
  if (byType(ctx, "orchestrator.airflow").length) v("mwaa_role_arn", "string", "MWAA execution role");
  if (byType(ctx, "storage.postgres").length) v("db_subnet_group_name", "string", "DB subnet group");
  if (byType(ctx, "storage.redis").length) v("cache_subnet_group_name", "string", "ElastiCache subnet group");
  if (byType(ctx, "ingest.firehose").length && !byType(ctx, "storage.s3", "storage.iceberg").length) v("firehose_destination_bucket_arn", "string", "Destination bucket for Firehose");
  const external = full.arch.components.filter((c) => !managed(c));
  const notTf = ctx.arch.components.filter((c) => ["source", "batch"].includes(c.type.kind) || ["compute.k8s_service", "compute.spark_streaming", "serving.bi_dashboard", "serving.reverse_etl", "serving.alerts", "serving.app", "compute.llm_enrichment", "governance.pii_masking", "governance.dq_check", "storage.warehouse_table", "storage.clickhouse", "ingest.debezium", "orchestrator.dagster", "warehouse.databricks_sql"].includes(c.typeId));
  const readme = [
    `# Terraform for ${ctx.arch.name}`,
    "",
    "Generated by Preflight. Every sized value carries a comment explaining the simulated load it comes from.",
    "",
    "```bash",
    "terraform init && terraform validate && terraform plan -var-file=env.tfvars",
    "```",
    "",
    "Not managed here (see other generated folders or your platform tooling):",
    "",
    ...notTf.map((c) => `- \`${c.id}\` (${c.preset?.title ?? c.type.title})`),
    ...external.map((c) => `- \`${c.id}\` (${c.preset!.title}: provision with the vendor's own Terraform provider or console)`),
    ...notes.map((n) => `- ${n}`),
    "",
  ].join("\n");
  return {
    "terraform/versions.tf": `${header(ctx, "Terraform providers")}\n\n${renderAll([tf, ...providers])}`,
    "terraform/variables.tf": renderAll(vars),
    "terraform/main.tf": `${header(ctx, "Infrastructure")}\n\n${blocks.length ? renderAll(blocks) : "# No Terraform-managed components in this design.\n"}`,
    "terraform/outputs.tf": outputs.length ? renderAll(outputs) : "# no outputs\n",
    "terraform/README.md": readme,
  };
}
