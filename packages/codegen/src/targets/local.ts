import { stringify } from "yaml";
import { formatDuration, type ResolvedComponent } from "@preflight/core";
import { byType, downstreamOf, header, kafkaPartitions, lagAlertSeconds, num, upstreamOf, type GenContext } from "../sizing";

const STREAM_TYPES = ["stream.kafka", "stream.kinesis", "stream.pubsub", "queue.sqs"];

/** Topic name used locally for a stream component. */
const topic = (c: ResolvedComponent) => c.id.replace(/_/g, "-");

/**
 * A laptop-sized replica of the design: every stream becomes a Redpanda topic, object storage becomes MinIO,
 * databases run in containers, and a generator replays the sources at a scaled-down rate. A measuring consumer
 * writes metrics.csv that `preflight calibrate backtest` compares against the twin.
 */
export function compose(ctx: GenContext, opts: { scale?: number } = {}): Record<string, string> {
  const scale = opts.scale ?? 0.01;
  const services: Record<string, unknown> = {};
  const streams = byType(ctx, ...STREAM_TYPES);
  const needsKafka = streams.length > 0 || byType(ctx, "compute.flink", "compute.spark_streaming", "ingest.debezium").length > 0;
  if (needsKafka) {
    services.redpanda = {
      image: "redpandadata/redpanda:latest",
      command: [
        "redpanda",
        "start",
        "--overprovisioned",
        "--smp",
        "1",
        "--memory",
        "1G",
        "--reserve-memory",
        "0M",
        "--node-id",
        "0",
        "--check=false",
        "--kafka-addr",
        "PLAINTEXT://0.0.0.0:9092",
        "--advertise-kafka-addr",
        "PLAINTEXT://redpanda:9092",
      ],
      ports: ["9092:9092", "9644:9644"],
      healthcheck: { test: ["CMD-SHELL", "rpk cluster health | grep -q 'Healthy:.*true'"], interval: "5s", retries: 20 },
    };
    services["create-topics"] = {
      image: "redpandadata/redpanda:latest",
      depends_on: { redpanda: { condition: "service_healthy" } },
      entrypoint: ["/bin/bash", "/scripts/create-topics.sh"],
      volumes: ["./kafka:/scripts:ro"],
    };
  }
  if (byType(ctx, "storage.s3", "storage.iceberg").length) {
    services.minio = {
      image: "minio/minio:latest",
      command: ["server", "/data", "--console-address", ":9001"],
      environment: { MINIO_ROOT_USER: "preflight", MINIO_ROOT_PASSWORD: "preflight-local" },
      ports: ["9000:9000", "9001:9001"],
    };
  }
  for (const c of byType(ctx, "storage.postgres")) {
    services[c.id.replace(/_/g, "-")] = { image: "postgres:16", environment: { POSTGRES_PASSWORD: "preflight", POSTGRES_DB: c.id }, ports: ["5432"] };
  }
  for (const c of byType(ctx, "storage.redis")) services[c.id.replace(/_/g, "-")] = { image: "valkey/valkey:8", ports: ["6379"] };
  for (const c of byType(ctx, "storage.clickhouse")) services[c.id.replace(/_/g, "-")] = { image: "clickhouse/clickhouse-server:latest", ports: ["8123", "9000"], ulimits: { nofile: { soft: 262144, hard: 262144 } } };
  if (byType(ctx, "queue.sqs").length) services.elasticmq = { image: "softwaremill/elasticmq-native:latest", ports: ["9324:9324"] };

  const sources = ctx.arch.components.filter((c) => c.type.kind === "source");
  const gens: Array<{ id: string; topic: string; rate: number; size: number; keys: number; skew: number }> = [];
  for (const s of sources) {
    const first = downstreamOf(ctx, s.id)[0];
    if (!first) continue;
    // Walk to the first stream so the generator produces where the real producers would.
    const target = STREAM_TYPES.includes(first.typeId) ? first : downstreamOf(ctx, first.id).find((d) => STREAM_TYPES.includes(d.typeId));
    if (!target) continue;
    const rate = Math.max(5, Math.round((s.type.model.source!.rate(s.params) || 1) * scale));
    gens.push({ id: s.id, topic: topic(target), rate, size: Math.round(s.type.model.source!.recordSize(s.params)), keys: Math.max(1, Math.round(num(s.params, "keys", 1e5))), skew: num(s.params, "keySkew", 0) });
  }
  if (gens.length && needsKafka) {
    services["traffic-generator"] = {
      image: "python:3.12-slim",
      depends_on: { "create-topics": { condition: "service_completed_successfully" } },
      working_dir: "/app",
      volumes: ["./smoke:/app"],
      command: ["sh", "-c", "pip install -q confluent-kafka && python generate.py"],
      environment: { BOOTSTRAP: "redpanda:9092", SOURCES: JSON.stringify(gens) },
    };
    const consumed = streams.map((s) => ({ component: downstreamOf(ctx, s.id)[0]?.id ?? s.id, topic: topic(s) }));
    services["measure"] = {
      image: "python:3.12-slim",
      depends_on: { "create-topics": { condition: "service_completed_successfully" } },
      working_dir: "/app",
      volumes: ["./smoke:/app"],
      command: ["sh", "-c", "pip install -q confluent-kafka && python measure.py"],
      environment: { BOOTSTRAP: "redpanda:9092", TOPICS: JSON.stringify(consumed), SOURCES: JSON.stringify(gens.map((g) => ({ id: g.id, rate: g.rate }))), SCALE: String(scale) },
    };
  }
  const doc = { name: ctx.prefix, services };
  const createTopics = [
    "#!/bin/bash",
    "set -euo pipefail",
    ...streams.map((s) => {
      const parts = s.typeId === "stream.kafka" ? kafkaPartitions(ctx, s).partitions : s.typeId === "stream.kinesis" ? Math.max(1, num(s.params, "shards", 4)) : 6;
      const retentionMs = Math.round(Math.min(num(s.params, "retention", 86400), 30 * 86400) * 1000);
      return `rpk topic create ${topic(s)} -X brokers=redpanda:9092 --partitions ${Math.min(parts, 64)} --replicas 1 -c retention.ms=${retentionMs} || true`;
    }),
    'echo "topics ready"',
    "",
  ].join("\n");
  return {
    "local/docker-compose.yml": `${header(ctx, "Local mini-stack")}\n# Scale: sources replay at ${scale * 100}% of the designed rate.\n${stringify(doc, { lineWidth: 140 })}`,
    "local/kafka/create-topics.sh": createTopics,
    "local/smoke/generate.py": GENERATOR_PY,
    "local/smoke/measure.py": MEASURE_PY,
    "local/README.md": [
      `# Local smoke test for ${ctx.arch.name}`,
      "",
      `A laptop-sized replica: streams → Redpanda, object storage → MinIO, databases in containers. Sources replay at ${scale * 100}% of the designed rate.`,
      "",
      "```bash",
      "docker compose up -d && sleep 600 && docker compose cp measure:/app/metrics.csv ./metrics.csv",
      "preflight calibrate backtest ../../<spec>.yaml --metrics metrics.csv   # how close is the twin to reality?",
      "```",
      "",
      "`measure.py` records consumer throughput and end-to-end lag per topic (scaled back to production rates) in the",
      "same CSV format the backtest expects, so a real run can calibrate the simulator.",
      "",
    ].join("\n"),
  };
}

export function kafkaTopics(ctx: GenContext): Record<string, string> {
  const topics = byType(ctx, "stream.kafka").map((c) => {
    const part = kafkaPartitions(ctx, c);
    const rf = Math.max(1, num(c.params, "replication", 3));
    const retention = num(c.params, "retention", 3 * 86400);
    return {
      name: topic(c),
      partitions: part.partitions,
      replicationFactor: rf,
      configs: {
        "retention.ms": String(Math.round(retention * 1000)),
        "min.insync.replicas": String(Math.max(1, Math.min(2, rf - 1))),
        "cleanup.policy": "delete",
        "max.message.bytes": "1048588",
      },
      consumers: downstreamOf(ctx, c.id).map((d) => ({ group: d.id, alertOnLagSeconds: Math.round(lagAlertSeconds(ctx, retention)) })),
      rationale: part.why,
    };
  });
  if (!topics.length) return {};
  const script = topics.map((t) => `rpk topic create ${t.name} --partitions ${t.partitions} --replicas ${t.replicationFactor} ${Object.entries(t.configs).map(([k, v]) => `-c ${k}=${v}`).join(" ")}`);
  return {
    "kafka/topics.yaml": `${header(ctx, "Kafka topics")}\n${stringify({ topics }, { lineWidth: 140 })}`,
    "kafka/create-topics.sh": ["#!/bin/bash", "# Usage: RPK_BROKERS=... ./create-topics.sh", "set -euo pipefail", ...script, ""].join("\n"),
  };
}

export function k8s(ctx: GenContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of byType(ctx, "compute.k8s_service", "governance.pii_masking", "governance.dq_check")) {
    const p = c.params;
    const name = c.id.replace(/_/g, "-");
    const auto = c.type.model.autoscale?.(p);
    const replicas = num(p, "replicas", 2);
    const docs: unknown[] = [
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name, labels: { app: name, "preflight/component": c.id } },
        spec: {
          replicas: auto ? auto.min : replicas,
          selector: { matchLabels: { app: name } },
          template: {
            metadata: { labels: { app: name } },
            spec: {
              topologySpreadConstraints: [{ maxSkew: 1, topologyKey: "topology.kubernetes.io/zone", whenUnsatisfiable: "ScheduleAnyway", labelSelector: { matchLabels: { app: name } } }],
              containers: [
                {
                  name,
                  image: `REGISTRY/${name}:latest`,
                  resources: { requests: { cpu: String(num(p, "cpu", 1)), memory: `${num(p, "memory", 2)}Gi` }, limits: { memory: `${num(p, "memory", 2)}Gi` } },
                  env: upstreamOf(ctx, c.id).filter((u) => u.typeId === "stream.kafka").map((u) => ({ name: "KAFKA_TOPIC", value: topic(u) })),
                  readinessProbe: { httpGet: { path: "/ready", port: 8080 }, periodSeconds: 5 },
                },
              ],
            },
          },
        },
      },
    ];
    if (auto) {
      docs.push({
        apiVersion: "autoscaling/v2",
        kind: "HorizontalPodAutoscaler",
        metadata: { name },
        spec: {
          scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name },
          minReplicas: auto.min,
          maxReplicas: auto.max,
          metrics: [{ type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: Math.round(auto.target * 100) } } }],
          behavior: { scaleDown: { stabilizationWindowSeconds: auto.scaleDownDelay } },
        },
      });
    }
    docs.push({ apiVersion: "policy/v1", kind: "PodDisruptionBudget", metadata: { name }, spec: { minAvailable: 1, selector: { matchLabels: { app: name } } } });
    out[`k8s/${name}.yaml`] = `${header(ctx, `${c.label} manifests`)}\n# Pods start in ~${formatDuration(num(p, "podStartup", 45))} (simulated autoscaling lag).\n${docs.map((d) => stringify(d, { lineWidth: 140 })).join("---\n")}`;
  }
  return out;
}

const GENERATOR_PY = `"""Synthetic traffic generator generated by Preflight.

Replays each source at a scaled-down rate with the designed record size and key skew (Zipf), stamping every
record with its creation time so measure.py can compute end-to-end latency.
"""
import json, os, random, time, bisect
from confluent_kafka import Producer

sources = json.loads(os.environ["SOURCES"])
producer = Producer({"bootstrap.servers": os.environ.get("BOOTSTRAP", "localhost:9092"), "linger.ms": 5})

def zipf_cdf(n, s):
    n = min(n, 100_000)
    weights = [1 / ((k + 1) ** s) if s > 0 else 1 for k in range(n)]
    total, acc, cdf = sum(weights), 0.0, []
    for w in weights:
        acc += w / total
        cdf.append(acc)
    return cdf

cdfs = {s["id"]: zipf_cdf(s["keys"], s["skew"]) for s in sources}
next_at = {s["id"]: time.time() for s in sources}
print("generating", [(s["id"], s["rate"]) for s in sources], flush=True)
while True:
    now = time.time()
    for s in sources:
        while next_at[s["id"]] <= now:
            key = bisect.bisect_left(cdfs[s["id"]], random.random())
            payload = {"source": s["id"], "key": key, "created": time.time(), "pad": "x" * max(0, s["size"] - 80)}
            producer.produce(s["topic"], key=str(key), value=json.dumps(payload))
            next_at[s["id"]] += random.expovariate(s["rate"])
    producer.poll(0)
    time.sleep(0.001)
`;

const MEASURE_PY = `"""Measuring consumer generated by Preflight.

Consumes each topic as its downstream component would, and writes metrics.csv (timestamp,component,metric,value)
every 10 s: input rates (scaled back up to production), throughput and end-to-end lag. Feed it to
\`preflight calibrate backtest\` to measure how well the twin predicts this run.
"""
import csv, json, os, time
from confluent_kafka import Consumer

topics = json.loads(os.environ["TOPICS"])
sources = json.loads(os.environ["SOURCES"])
scale = float(os.environ.get("SCALE", "0.01"))
consumer = Consumer({"bootstrap.servers": os.environ.get("BOOTSTRAP", "localhost:9092"), "group.id": "preflight-measure", "auto.offset.reset": "earliest"})
consumer.subscribe([t["topic"] for t in topics])
component_of = {t["topic"]: t["component"] for t in topics}
start = time.time()
window, counts, lags = start, {}, {}
with open("metrics.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["timestamp", "component", "metric", "value"])
    while True:
        msg = consumer.poll(0.2)
        if msg is not None and not msg.error():
            c = component_of.get(msg.topic(), msg.topic())
            counts[c] = counts.get(c, 0) + 1
            try:
                lags[c] = max(lags.get(c, 0.0), time.time() - json.loads(msg.value())["created"])
            except Exception:
                pass
        if time.time() - window >= 10:
            t = round(time.time() - start)
            for s in sources:
                w.writerow([t, s["id"], "rate", s["rate"] / scale])
            for c, n in counts.items():
                w.writerow([t, c, "throughput", n / 10 / scale])
                w.writerow([t, c, "lag_seconds", round(lags.get(c, 0.0), 3)])
            f.flush()
            window, counts, lags = time.time(), {}, {}
`;
