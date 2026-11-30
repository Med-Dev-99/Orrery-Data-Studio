import type { ArchitectureSpec, ComponentSpec, FlowSpec } from "@preflight/core";
import { safeId, type ImportResult } from "./dbt";

interface TfInstance {
  attributes: Record<string, unknown>;
}

interface TfResource {
  mode: string;
  type: string;
  name: string;
  instances: TfInstance[];
}

export interface TerraformState {
  version: number;
  resources: TfResource[];
}

const SNOWFLAKE_SIZE: Record<string, string> = { XSMALL: "XS", "X-SMALL": "XS", SMALL: "S", MEDIUM: "M", LARGE: "L", XLARGE: "XL", "X-LARGE": "XL", XXLARGE: "2XL", "2X-LARGE": "2XL", XXXLARGE: "3XL", "3X-LARGE": "3XL", X4LARGE: "4XL", "4X-LARGE": "4XL" };

const first = <T>(v: unknown): T | undefined => (Array.isArray(v) ? (v[0] as T) : (v as T | undefined));
const numAttr = (a: Record<string, unknown>, k: string): number | undefined => (typeof a[k] === "number" ? (a[k] as number) : undefined);
const strAttr = (a: Record<string, unknown>, k: string): string | undefined => (typeof a[k] === "string" ? (a[k] as string) : undefined);

/** Maps a Terraform state (v4 JSON) to components, wiring flows from event-source mappings, Firehose and S3 notifications. */
export function importTerraformState(state: TerraformState): ImportResult {
  if (!state || !Array.isArray(state.resources)) throw new Error("Not a Terraform state file (expected { version, resources: [...] })");
  const components: Record<string, ComponentSpec> = {};
  const flows: FlowSpec[] = [];
  const warnings: string[] = [];
  const unmapped: string[] = [];
  const byArn = new Map<string, string>();
  const byName = new Map<string, string>();
  const used = new Set<string>();
  const claim = (base: string) => {
    let id = safeId(base);
    for (let i = 2; used.has(id); i++) id = `${safeId(base)}_${i}`;
    used.add(id);
    return id;
  };
  const register = (id: string, a: Record<string, unknown>, ...names: Array<string | undefined>) => {
    const arn = strAttr(a, "arn");
    if (arn) byArn.set(arn, id);
    for (const n of names) if (n) byName.set(n, id);
    const ids = [arn, ...names].filter((x): x is string => !!x);
    if (ids.length) components[id].resourceIds = [...new Set(ids)];
  };
  const managed = state.resources.filter((r) => r.mode === "managed");
  // Pass 1: components.
  for (const r of managed) {
    r.instances.forEach((inst, i) => {
      const a = inst.attributes ?? {};
      const base = r.instances.length > 1 ? `${r.name}_${i}` : r.name;
      let id: string | undefined;
      switch (r.type) {
        case "aws_msk_cluster":
        case "aws_msk_serverless_cluster": {
          id = claim(base);
          const bn = first<Record<string, unknown>>(a.broker_node_group_info);
          components[id] = { type: "stream.kafka", label: strAttr(a, "cluster_name") ?? r.name, params: { brokers: numAttr(a, "number_of_broker_nodes") ?? 3 }, notes: bn?.instance_type ? `broker type ${String(bn.instance_type)}` : undefined };
          register(id, a, strAttr(a, "cluster_name"));
          break;
        }
        case "aws_kinesis_stream": {
          id = claim(base);
          const mode = first<Record<string, unknown>>(a.stream_mode_details);
          components[id] = {
            type: "stream.kinesis",
            label: strAttr(a, "name") ?? r.name,
            params: {
              mode: mode?.stream_mode === "ON_DEMAND" ? "on_demand" : "provisioned",
              ...(numAttr(a, "shard_count") ? { shards: numAttr(a, "shard_count")! } : {}),
              retention: `${numAttr(a, "retention_period") ?? 24}h`,
            },
          };
          register(id, a, strAttr(a, "name"));
          break;
        }
        case "aws_sqs_queue":
          id = claim(base);
          components[id] = { type: "queue.sqs", label: strAttr(a, "name") ?? r.name, params: { retention: `${numAttr(a, "message_retention_seconds") ?? 345600}s`, fifo: a.fifo_queue === true } };
          register(id, a, strAttr(a, "name"), strAttr(a, "url"));
          break;
        case "aws_lambda_function": {
          id = claim(base);
          const reserved = numAttr(a, "reserved_concurrent_executions");
          components[id] = {
            type: "compute.lambda",
            label: strAttr(a, "function_name") ?? r.name,
            params: { memory: `${numAttr(a, "memory_size") ?? 128}MB`, ...(reserved !== undefined && reserved >= 0 ? { concurrencyLimit: Math.max(1, reserved) } : {}) },
          };
          register(id, a, strAttr(a, "function_name"), strAttr(a, "invoke_arn"));
          break;
        }
        case "aws_kinesis_firehose_delivery_stream": {
          id = claim(base);
          const s3 = first<Record<string, unknown>>(a.extended_s3_configuration);
          components[id] = {
            type: "ingest.firehose",
            label: strAttr(a, "name") ?? r.name,
            params: { ...(s3?.buffering_interval ? { bufferInterval: `${s3.buffering_interval}s` } : {}), ...(s3?.buffering_size ? { bufferSize: `${s3.buffering_size}MB` } : {}) },
          };
          register(id, a, strAttr(a, "name"));
          break;
        }
        case "aws_s3_bucket":
          id = claim(base);
          components[id] = { type: "storage.s3", label: strAttr(a, "bucket") ?? r.name };
          register(id, a, strAttr(a, "bucket"), strAttr(a, "id"));
          break;
        case "aws_db_instance":
        case "aws_rds_cluster": {
          id = claim(base);
          const cls = (strAttr(a, "instance_class") ?? "db.r6g.large").replace(/^db\./, "");
          components[id] = {
            type: "storage.postgres",
            label: strAttr(a, "identifier") ?? strAttr(a, "cluster_identifier") ?? r.name,
            params: { instanceClass: ["r6g.large", "r6g.xlarge", "r6g.2xlarge", "r6g.4xlarge", "r6g.8xlarge"].includes(cls) ? cls : "r6g.large", multiAz: a.multi_az === true },
            notes: `engine ${strAttr(a, "engine") ?? "?"}, class ${cls}`,
          };
          register(id, a, strAttr(a, "identifier"));
          break;
        }
        case "aws_elasticache_replication_group":
          id = claim(base);
          components[id] = { type: "storage.redis", label: strAttr(a, "replication_group_id") ?? r.name, params: { nodes: numAttr(a, "num_node_groups") ?? 1, replicasPerShard: numAttr(a, "replicas_per_node_group") ?? 1 } };
          register(id, a, strAttr(a, "replication_group_id"));
          break;
        case "aws_kinesisanalyticsv2_application": {
          id = claim(base);
          const flink = first<Record<string, unknown>>(first<Record<string, unknown>>(a.application_configuration)?.flink_application_configuration);
          const par = first<Record<string, unknown>>(flink?.parallelism_configuration);
          components[id] = { type: "compute.flink", label: strAttr(a, "name") ?? r.name, params: { parallelism: Number(par?.parallelism ?? 1), autoscale: par?.auto_scaling_enabled === true } };
          register(id, a, strAttr(a, "name"));
          break;
        }
        case "aws_glue_job":
          id = claim(base);
          components[id] = { type: "batch.spark", label: strAttr(a, "name") ?? r.name, params: { platform: "glue", executors: numAttr(a, "number_of_workers") ?? 10 } };
          register(id, a, strAttr(a, "name"));
          break;
        case "aws_emrserverless_application":
        case "aws_emr_cluster":
          id = claim(base);
          components[id] = { type: "batch.spark", label: strAttr(a, "name") ?? r.name, params: { platform: "emr" } };
          register(id, a, strAttr(a, "name"));
          break;
        case "aws_mwaa_environment":
          id = claim(base);
          components[id] = { type: "orchestrator.airflow", label: strAttr(a, "name") ?? r.name, params: { workers: numAttr(a, "max_workers") ?? 2 } };
          register(id, a, strAttr(a, "name"));
          break;
        case "aws_apigatewayv2_api":
          id = claim(base);
          components[id] = { type: "ingest.gateway", label: strAttr(a, "name") ?? r.name };
          register(id, a, strAttr(a, "name"), strAttr(a, "id"));
          break;
        case "snowflake_warehouse":
          id = claim(base);
          components[id] = {
            type: "warehouse.snowflake",
            label: strAttr(a, "name") ?? r.name,
            params: {
              size: SNOWFLAKE_SIZE[(strAttr(a, "warehouse_size") ?? "MEDIUM").toUpperCase()] ?? "M",
              autoSuspend: `${numAttr(a, "auto_suspend") ?? 600}s`,
              minClusters: numAttr(a, "min_cluster_count") ?? 1,
              maxClusters: numAttr(a, "max_cluster_count") ?? 1,
            },
          };
          register(id, a, strAttr(a, "name"));
          break;
        default:
          if (!/(_policy|_role|_attachment|_security_group|_subnet|_vpc|_iam_|_route|_log_group|_kms|_permission|_alias|_version|_stage|_lifecycle|_public_access|_encryption|_notification|_event_source_mapping|_consumer|_topic|_subscription)/.test(r.type)) unmapped.push(`${r.type}.${r.name}`);
      }
    });
  }
  const resolveRef = (v: unknown): string | undefined => {
    if (typeof v !== "string") return undefined;
    if (byArn.has(v)) return byArn.get(v);
    for (const [arn, id] of byArn) if (v.startsWith(arn) || arn.endsWith(`:${v}`) || arn.endsWith(`/${v}`)) return id;
    return byName.get(v) ?? byName.get(v.split(":").pop() ?? "");
  };
  // Pass 2: wiring.
  for (const r of managed) {
    for (const inst of r.instances) {
      const a = inst.attributes ?? {};
      if (r.type === "aws_lambda_event_source_mapping") {
        const from = resolveRef(a.event_source_arn);
        const to = resolveRef(a.function_arn) ?? resolveRef(a.function_name);
        if (from && to) {
          flows.push(`${from} -> ${to}`);
          const fn = components[to];
          if (fn && typeof a.batch_size === "number") fn.params = { ...(fn.params ?? {}), batchSize: a.batch_size };
          if (fn && typeof a.parallelization_factor === "number") fn.params = { ...(fn.params ?? {}), parallelizationFactor: a.parallelization_factor };
          const dest = first<Record<string, unknown>>(first<Record<string, unknown>>(a.destination_config)?.on_failure);
          const dlq = resolveRef(dest?.destination_arn);
          if (dlq) flows.push(`${to}.errors -> ${dlq}`);
        } else warnings.push(`Unresolved event source mapping ${String(a.event_source_arn)} → ${String(a.function_name ?? a.function_arn)}`);
      }
      if (r.type === "aws_kinesis_firehose_delivery_stream") {
        const id = resolveRef(a.arn) ?? resolveRef(a.name);
        const src = resolveRef(first<Record<string, unknown>>(a.kinesis_source_configuration)?.kinesis_stream_arn) ?? resolveRef(first<Record<string, unknown>>(a.msk_source_configuration)?.msk_cluster_arn);
        const dst = resolveRef(first<Record<string, unknown>>(a.extended_s3_configuration)?.bucket_arn);
        if (id && src) flows.push(`${src} -> ${id}`);
        if (id && dst) flows.push(`${id} -> ${dst}`);
      }
      if (r.type === "aws_s3_bucket_notification") {
        const bucket = resolveRef(a.bucket);
        for (const l of (a.lambda_function as Array<Record<string, unknown>> | undefined) ?? []) {
          const fn = resolveRef(l.lambda_function_arn);
          if (bucket && fn) flows.push(`${bucket} -> ${fn}`);
        }
        for (const q of (a.queue as Array<Record<string, unknown>> | undefined) ?? []) {
          const qu = resolveRef(q.queue_arn);
          if (bucket && qu) flows.push(`${bucket} -> ${qu}`);
        }
      }
      if (r.type === "aws_sqs_queue" && typeof a.redrive_policy === "string" && a.redrive_policy) {
        try {
          const rp = JSON.parse(a.redrive_policy) as { deadLetterTargetArn?: string };
          const self = resolveRef(a.arn);
          const dlq = resolveRef(rp.deadLetterTargetArn);
          if (self && dlq) warnings.push(`${self} redrives to ${dlq} (consumer-side DLQ; connect the consumer's errors port to ${dlq})`);
        } catch {
          /* ignore */
        }
      }
    }
  }
  // Components that receive nothing get an assumed source so the twin is simulatable.
  const inbound = new Set(flows.map((f) => (typeof f === "string" ? f.split("->").pop()!.trim().split(".")[0] : f.to)));
  const entry = Object.entries(components).filter(([id, c]) => !inbound.has(id) && ["stream.kafka", "stream.kinesis", "queue.sqs", "ingest.gateway"].includes(c.type));
  for (const [id, c] of entry) {
    const src = claim(`${id}_producers`);
    components[src] = { type: "source.events", label: `Producers of ${c.label ?? id}`, params: { rate: "1k/s" }, notes: "Assumed traffic: replace with the real producer rate (or calibrate from metrics)." };
    flows.push(`${src} -> ${id}`);
  }
  if (entry.length) warnings.push(`Added ${entry.length} assumed producer source(s) at 1k/s; set real rates.`);
  const spec: ArchitectureSpec = { version: 1, name: "terraform-import", description: "Imported from Terraform state.", components, flows: [...new Set(flows.map((f) => (typeof f === "string" ? f : JSON.stringify(f))))].map((f) => (f.startsWith("{") ? JSON.parse(f) : f)) };
  return {
    spec,
    warnings,
    unmapped,
    summary: `${Object.keys(components).length} components, ${spec.flows!.length} flows from ${managed.length} managed resources (${unmapped.length} unmapped).`,
  };
}
