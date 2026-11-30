import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import { parseArchitectureYaml } from "@preflight/core";
import { generate, TARGETS } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const load = (f: string) => parseArchitectureYaml(readFileSync(join(here, "../../../examples", f), "utf8")).arch!;

function balanced(s: string): boolean {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' && s[i - 1] !== "\\") inStr = !inStr;
    if (inStr) continue;
    if (ch === "#") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (ch === "{" || ch === "[") depth++;
    if (ch === "}" || ch === "]") depth--;
    if (depth < 0) return false;
  }
  return depth === 0 && !inStr;
}

describe("codegen", () => {
  it.each(["realtime-fraud.yaml", "batch-elt.yaml", "iot-telemetry.yaml", "cdc-lakehouse.yaml", "llm-enrichment.yaml", "selfhosted-saas.yaml"])("generates every target for %s", (f) => {
    const b = generate(load(f), "all");
    expect(b.targets).toEqual([...TARGETS]);
    for (const [path, content] of Object.entries(b.files)) {
      expect(content.length, path).toBeGreaterThan(0);
      if (path.endsWith(".tf")) expect(balanced(content), path).toBe(true);
      if (path.endsWith(".yaml") || path.endsWith(".yml")) {
        for (const d of parseAllDocuments(content) as Array<{ errors: unknown[] }>) expect(d.errors, path).toEqual([]);
      }
      if (path.endsWith(".json")) expect(() => JSON.parse(content), path).not.toThrow();
    }
  });

  it("sizes Kinesis shards and Lambda concurrency from the simulated peak", () => {
    const tf = generate(load("iot-telemetry.yaml"), ["terraform"]).files["terraform/main.tf"];
    expect(tf).toMatch(/resource "aws_kinesis_stream" "telemetry"/);
    const shards = Number(/shard_count\s+=\s+(\d+)/.exec(tf)![1]);
    expect(shards).toBeGreaterThanOrEqual(48);
    expect(tf).toMatch(/reserved_concurrent_executions\s+=\s+\d+/);
    expect(tf).toMatch(/aws_lambda_event_source_mapping/);
  });

  it("writes MSK, Firehose, Flink and S3 resources for the fraud design", () => {
    const files = generate(load("realtime-fraud.yaml"), ["terraform", "kafka", "alerts"]).files;
    const tf = files["terraform/main.tf"];
    for (const r of ["aws_msk_cluster", "aws_kinesisanalyticsv2_application", "aws_kinesis_firehose_delivery_stream", "aws_s3_bucket", "aws_db_instance", "aws_apigatewayv2_stage"]) expect(tf).toContain(r);
    expect(files["kafka/topics.yaml"]).toMatch(/partitions: 32/);
    expect(files["observability/prometheus-rules.yaml"]).toMatch(/consumer_lag/);
  });

  it("builds a dbt project and an Airflow DAG with dependencies", () => {
    const files = generate(load("batch-elt.yaml"), ["dbt", "airflow", "terraform"]).files;
    expect(files["dbt/models/staging/stg_crm.sql"]).toMatch(/materialized='incremental'/);
    expect(files["dbt/models/marts/dim_customers.sql"]).toMatch(/ref\('stg_crm'\)/);
    const dag = Object.entries(files).find(([p]) => p.startsWith("airflow/dags/"))![1];
    expect(dag).toMatch(/stg_crm >> dim_customers/);
    expect(files["terraform/main.tf"]).toMatch(/snowflake_warehouse/);
  });

  it("produces a local stack with a traffic generator", () => {
    const files = generate(load("realtime-fraud.yaml"), ["compose"]).files;
    const doc = parse(files["local/docker-compose.yml"]);
    expect(Object.keys(doc.services)).toEqual(expect.arrayContaining(["redpanda", "traffic-generator", "measure", "minio"]));
    expect(files["local/smoke/generate.py"]).toMatch(/confluent_kafka/);
  });
});

describe("product presets in Terraform", () => {
  it("provisions AWS products and leaves other vendors to their own tooling", () => {
    const arch = parseArchitectureYaml(`
name: multi-vendor
components:
  app: { type: source.events, params: { rate: 2k/s } }
  hub: { type: azure.event_hubs }
  kds: { type: aws.kinesis }
  fn: { type: aws.lambda }
  cc: { type: confluent.standard }
flows:
  - app -> hub -> fn
  - app -> kds
  - app -> cc
`).arch!;
    const { files } = generate(arch, ["terraform"]);
    const main = files["terraform/main.tf"];
    expect(main).toMatch(/resource "aws_kinesis_stream" "kds"/);
    expect(main).not.toMatch(/"hub"/);
    expect(main).not.toMatch(/aws_msk_cluster/);
    // The function's event source is Event Hubs, so no AWS event source mapping is generated for it.
    expect(main).not.toMatch(/aws_kinesis_stream\.hub/);
    expect(files["terraform/README.md"]).toMatch(/Azure Event Hubs \(Standard\): provision with the vendor/);
    expect(files["terraform/README.md"]).toMatch(/Confluent Cloud Standard/);
  });

  it("selfhost: one compose project per server, private binds, backups with timers, Hetzner Terraform", () => {
    const b = generate(load("selfhosted-saas.yaml"), ["selfhost"]);
    const f = b.files;
    for (const server of ["vps-edge", "vps-data", "vps-ops"]) expect(f[`selfhost/servers/${server}/compose.yaml`], server).toBeDefined();
    const edge = parse(f["selfhost/servers/vps-edge/compose.yaml"]);
    const data = parse(f["selfhost/servers/vps-data/compose.yaml"]);
    // Only the proxy publishes on all interfaces; databases bind to the private address.
    expect(edge.services["web-proxy"].ports).toContain("443:443");
    expect(edge.services["events-proxy"]).toBeUndefined(); // merged into one Caddy
    expect(data.services["app-db"].ports).toEqual(["${PRIVATE_IP}:5432:5432"]);
    expect(data.services["app-db"].deploy.resources.limits.memory).toBe("4096M");
    // Remote producers reach the broker on its external listener.
    expect(edge.services.collector.environment.EVENTS_BUS_ADDR).toBe("${HOST_VPS_DATA}:19092");
    expect(data.services["ingest-worker"].environment.EVENTS_BUS_ADDR).toBe("events-bus:9092");
    // Caddy sites and backups.
    expect(f["selfhost/servers/vps-edge/Caddyfile"]).toContain("{$WEB_PROXY_DOMAIN} {");
    expect(f["selfhost/servers/vps-data/backup/app-db-backup.sh"]).toContain("pg_basebackup");
    expect(f["selfhost/servers/vps-data/backup/analytics-backup.sh"]).toContain("b2:${B2_BUCKET}");
    expect(f["selfhost/servers/vps-data/systemd/app-db-backup.timer"]).toContain("OnCalendar=*-*-* 03:00:00");
    // Monitoring on the ops server scrapes every server.
    expect(f["selfhost/servers/vps-ops/monitoring/prometheus.yml.j2"]).toContain("hostvars['vps-data'].private_ip");
    expect(f["selfhost/terraform/main.tf"]).toContain('resource "hcloud_server" "vps_data"');
    expect(f["selfhost/terraform/main.tf"]).toContain('server_type  = "ccx23"');
    expect(balanced(f["selfhost/terraform/main.tf"])).toBe(true);
    expect(f["selfhost/README.md"]).toContain("## Backups and restore");
  });

  it("selfhost: schedules translate to systemd calendars", async () => {
    const { onCalendar } = await import("../src/targets/selfhost");
    expect(onCalendar("0 3 * * *").calendar).toBe("*-*-* 03:00:00");
    expect(onCalendar("30 2 * * 1").calendar).toBe("Mon *-*-* 02:30:00");
    expect(onCalendar("*/15 * * * *").calendar).toBe("*-*-* *:0/15:00");
    expect(onCalendar("every 15m").calendar).toBe("*:0/15");
    expect(onCalendar("@hourly").calendar).toBe("hourly");
  });
});
