/**
 * Self-hosting profiles: how each base type (and each self-hostable product) runs on a server you manage.
 * The footprint is what the component needs at 100% of its modelled capacity; the simulator scales CPU with
 * utilisation, so a quiet database leaves cores to its neighbours and a busy one starves them.
 *
 * Images are pinned to a release line; bump them when you generate. `opsHours` is the monthly hands-on work of
 * running the thing yourself (upgrades, tuning, failovers, restore drills) and feeds the TCO when
 * `settings.labourRate` is set.
 */
import { bool, num, str } from "./common";
import type { HostResources, Params, SelfHostProfile } from "./types";

const fixed =
  (cpu: number, memGb: number, diskGb: number, gpuGb?: number) =>
  (): HostResources => ({ cpu, memGb, diskGb, ...(gpuGb ? { gpuGb } : {}) });

const PG_VCPU: Record<string, [number, number]> = {
  "r6g.large": [2, 16],
  "r6g.xlarge": [4, 32],
  "r6g.2xlarge": [8, 64],
  "r6g.4xlarge": [16, 128],
  "r6g.8xlarge": [32, 256],
};

function pgResources(p: Params): HostResources {
  const [cpu, mem] = PG_VCPU[str(p, "instanceClass", "r6g.large")] ?? [2, 16];
  // A self-run Postgres is usually sized smaller than the RDS class it is modelled on; memory is shared_buffers +
  // OS cache, so a quarter of the class memory is the working minimum.
  return { cpu, memGb: Math.max(1, mem / 4), diskGb: num(p, "storageGb", 200) };
}

const replicas = (p: Params, key: string, d = 1) => Math.max(1, Math.round(num(p, key, d)));

/** Profiles of base types. A type without one is managed-only (Kinesis, Snowflake, Lambda...). */
export const BASE_PROFILES: Record<string, SelfHostProfile> = {
  "ingest.debezium": {
    image: "quay.io/debezium/connect:3.1",
    ports: [8083],
    resources: (p) => ({ cpu: Math.max(1, replicas(p, "tasks", 1)), memGb: 2, diskGb: 2 }),
    opsHours: 3,
    env: { BOOTSTRAP_SERVERS: "${KAFKA_BOOTSTRAP}", GROUP_ID: "connect", CONFIG_STORAGE_TOPIC: "connect_configs", OFFSET_STORAGE_TOPIC: "connect_offsets", STATUS_STORAGE_TOPIC: "connect_status" },
  },
  "stream.kafka": {
    image: "apache/kafka:3.9.1",
    ports: [9092],
    dataDir: "/var/lib/kafka/data",
    resources: (p) => ({ cpu: replicas(p, "brokers", 3) * 2, memGb: replicas(p, "brokers", 3) * 4, diskGb: 0 }),
    opsHours: 5,
    backup: "none",
    healthcheck: "/opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092 > /dev/null",
    notes: "Single-node KRaft: replication needs brokers on separate servers.",
  },
  "compute.flink": {
    image: "flink:1.20",
    ports: [8081],
    dataDir: "/opt/flink/checkpoints",
    resources: (p) => ({ cpu: replicas(p, "parallelism", 8), memGb: 2 + replicas(p, "parallelism", 8) * 2, diskGb: 20 }),
    opsHours: 6,
    command: ["standalone-job"],
  },
  "compute.spark_streaming": {
    image: "apache/spark:3.5.6",
    ports: [4040],
    resources: (p) => ({ cpu: replicas(p, "executors", 4) * replicas(p, "coresPerExecutor", 4), memGb: replicas(p, "executors", 4) * 4, diskGb: 20 }),
    opsHours: 6,
  },
  "compute.k8s_service": {
    image: "ghcr.io/OWNER/APP:latest",
    ports: [8080],
    resources: (p) => {
      const n = Math.max(replicas(p, "replicas", 3), bool(p, "autoscale", true) ? replicas(p, "minReplicas", 2) : 1);
      return { cpu: n * num(p, "cpu", 1), memGb: n * num(p, "memory", 2), diskGb: 1 };
    },
    opsHours: 0.5,
    healthcheck: "wget -qO- http://localhost:8080/health || exit 1",
  },
  "batch.python": { image: "python:3.12-slim", ports: [], resources: fixed(2, 4, 5), opsHours: 0.5, oneshot: true },
  "batch.spark": {
    image: "apache/spark:3.5.6",
    ports: [],
    resources: (p) => ({ cpu: replicas(p, "executors", 10) * 4, memGb: replicas(p, "executors", 10) * 8, diskGb: 50 }),
    opsHours: 2,
    oneshot: true,
  },
  "batch.dbt_model": { image: "ghcr.io/dbt-labs/dbt-postgres:1.9.latest", ports: [], resources: fixed(1, 1, 1), opsHours: 0.25, oneshot: true },
  "storage.postgres": {
    image: "postgres:17-alpine",
    ports: [5432],
    dataDir: "/var/lib/postgresql/data",
    env: { POSTGRES_USER: "app", POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}", POSTGRES_DB: "app" },
    healthcheck: "pg_isready -U app",
    resources: pgResources,
    opsHours: 2,
    backup: "pg_dump",
  },
  "storage.redis": {
    image: "valkey/valkey:8.1-alpine",
    ports: [6379],
    dataDir: "/data",
    healthcheck: "valkey-cli ping | grep -q PONG",
    resources: (p) => ({ cpu: replicas(p, "nodes", 2), memGb: replicas(p, "nodes", 2) * 2, diskGb: replicas(p, "nodes", 2) * 4 }),
    opsHours: 0.5,
    backup: "redis",
  },
  "storage.clickhouse": {
    image: "clickhouse/clickhouse-server:25.3",
    ports: [8123, 9000],
    dataDir: "/var/lib/clickhouse",
    healthcheck: "wget -qO- http://localhost:8123/ping || exit 1",
    resources: (p) => ({ cpu: replicas(p, "nodes", 3) * 4, memGb: replicas(p, "nodes", 3) * 8, diskGb: replicas(p, "nodes", 3) * 20 }),
    opsHours: 3,
    backup: "clickhouse",
    diskGrowth: 0.15,
  },
  "orchestrator.airflow": {
    image: "apache/airflow:3.0.2",
    ports: [8080],
    command: ["standalone"],
    dataDir: "/opt/airflow",
    resources: (p) => ({ cpu: 1 + replicas(p, "workers", 2), memGb: 2 + 2 * replicas(p, "workers", 2), diskGb: 10 }),
    opsHours: 4,
    backup: "volume",
    notes: "Standalone mode; production needs a Postgres metadata database and a separate scheduler.",
  },
  "serving.app": { image: "ghcr.io/OWNER/APP:latest", ports: [8080], resources: fixed(1, 1, 1), opsHours: 0.5, healthcheck: "wget -qO- http://localhost:8080/health || exit 1" },
  "network.proxy": {
    image: "caddy:2.10-alpine",
    ports: [80, 443],
    dataDir: "/data",
    resources: (p) => ({ cpu: replicas(p, "instances", 1) * num(p, "cores", 1), memGb: 0.25, diskGb: 1 }),
    opsHours: 0.25,
    public: true,
    backup: "none",
  },
  "ops.backup": { image: "restic/restic:0.18.0", ports: [], resources: fixed(1, 1, 2), opsHours: 0.5, oneshot: true },
};

type Override = Partial<Omit<SelfHostProfile, "resources">> & { cpu?: number; memGb?: number; diskGb?: number; gpuGb?: number; resources?: SelfHostProfile["resources"] };

const img = (image: string, ports: number[], cpu: number, memGb: number, diskGb: number, o: Override = {}): Override => ({ image, ports, cpu, memGb, diskGb, ...o });

/** Self-hosted products: image and footprint overrides. Managed products (cloud !== "self") are not hostable. */
export const PRESET_PROFILES: Record<string, Override> = {
  // streaming & messaging
  "apache.kafka": {},
  strimzi: { notes: "Strimzi needs Kubernetes (k3s on a single server works for small clusters)." },
  "redpanda.self_hosted": img("redpandadata/redpanda:v25.1.1", [9092, 9644], 2, 2, 0, { dataDir: "/var/lib/redpanda/data", command: ["redpanda", "start", "--mode", "dev-container", "--smp", "1"], opsHours: 2, healthcheck: "rpk cluster health | grep -q 'Healthy:.*true'" }),
  "nats.jetstream": img("nats:2.11-alpine", [4222, 8222], 1, 1, 0, { dataDir: "/data", command: ["-js", "-sd", "/data"], opsHours: 2 }),
  "apache.pulsar": img("apachepulsar/pulsar:4.0.4", [6650, 8080], 2, 4, 0, { command: ["bin/pulsar", "standalone"], dataDir: "/pulsar/data", opsHours: 8 }),
  rabbitmq: img("rabbitmq:4.1-management-alpine", [5672, 15672], 1, 1, 10, { dataDir: "/var/lib/rabbitmq", opsHours: 2, backup: "volume", healthcheck: "rabbitmq-diagnostics -q ping" }),
  activemq: img("apache/activemq-artemis:2.40.0-alpine", [61616, 8161], 1, 2, 10, { dataDir: "/var/lib/artemis-instance", opsHours: 3, backup: "volume" }),
  // routers & collectors
  "redpanda.connect": img("redpandadata/connect:4", [4195], 1, 0.5, 1, { opsHours: 0.5 }),
  vector: img("timberio/vector:0.47.0-alpine", [8686], 1, 0.5, 1, { opsHours: 0.5 }),
  fluent_bit: img("fluent/fluent-bit:4.0", [2020], 0.5, 0.25, 1, { opsHours: 0.5 }),
  logstash: img("docker.elastic.co/logstash/logstash:8.18.2", [5044, 9600], 2, 2, 2, { opsHours: 2 }),
  "apache.nifi": img("apache/nifi:2.4.0", [8443], 2, 4, 20, { dataDir: "/opt/nifi/nifi-current/data", opsHours: 4, backup: "volume" }),
  // ingestion
  debezium: {},
  kafka_connect: img("confluentinc/cp-kafka-connect:7.9.1", [8083], 2, 2, 2, { opsHours: 3 }),
  "kafka_connect.s3_sink": img("confluentinc/cp-kafka-connect:7.9.1", [8083], 1, 2, 2, { opsHours: 2 }),
  kong: img("kong:3.9", [8000, 8443, 8001], 1, 1, 1, { public: true, opsHours: 2, env: { KONG_DATABASE: "off", KONG_DECLARATIVE_CONFIG: "/kong/kong.yml" } }),
  nginx: img("nginx:1.28-alpine", [80, 443], 1, 0.25, 1, { public: true, opsHours: 0.5 }),
  "snowplow.collector": img("snowplow/scala-stream-collector-kafka:3.4.0", [8080], 1, 1, 1, { public: true, opsHours: 1 }),
  "airbyte.oss": img("airbyte/abctl:latest", [8000], 4, 8, 40, { hostAgent: true, opsHours: 4, notes: "Installed with abctl (kind cluster); needs 4 vCPU / 8 GB at minimum." }),
  dlt: img("python:3.12-slim", [], 1, 2, 5, { oneshot: true, opsHours: 0.5 }),
  meltano: img("meltano/meltano:latest-python3.12", [], 1, 2, 5, { oneshot: true, opsHours: 1 }),
  // stream processing & services
  "apache.flink": {},
  kafka_streams: img("ghcr.io/OWNER/APP:latest", [8080], 2, 2, 10, { opsHours: 2 }),
  "apache.spark_streaming": {},
  kubernetes: {},
  "kafka.consumer_group": {},
  vllm: img("vllm/vllm-openai:v0.9.1", [8000], 4, 32, 60, { gpuGb: 16, opsHours: 4, notes: "Needs an NVIDIA GPU server (Hetzner GEX44 or similar) and the NVIDIA container toolkit." }),
  ollama: img("ollama/ollama:0.9.0", [11434], 4, 16, 40, { gpuGb: 8, dataDir: "/root/.ollama", opsHours: 2 }),
  // batch
  "apache.spark": {},
  pandas: img("python:3.12-slim", [], 2, 8, 10, { oneshot: true, opsHours: 0.5 }),
  polars: img("python:3.12-slim", [], 4, 8, 10, { oneshot: true, opsHours: 0.5 }),
  duckdb: img("python:3.12-slim", [], 4, 8, 20, { oneshot: true, opsHours: 0.5 }),
  ray: img("rayproject/ray:2.46.0", [8265], 4, 8, 20, { opsHours: 4 }),
  dask: img("ghcr.io/dask/dask:latest", [8786, 8787], 4, 8, 10, { opsHours: 3 }),
  "dbt.core": {},
  sqlmesh: img("python:3.12-slim", [], 1, 1, 1, { oneshot: true, opsHours: 0.5 }),
  // lake / object storage
  minio: img("minio/minio:latest", [9000, 9001], 1, 2, 100, { dataDir: "/data", command: ["server", "/data", "--console-address", ":9001"], opsHours: 2, backup: "volume", diskGrowth: 1, notes: "MinIO stopped publishing community images in 2025; Garage or SeaweedFS are maintained alternatives." }),
  garage: img("dxflrs/garage:v1.1.0", [3900, 3903], 1, 1, 100, { dataDir: "/var/lib/garage", opsHours: 1.5, backup: "volume", diskGrowth: 1 }),
  seaweedfs: img("chrislusf/seaweedfs:3.89", [8333, 9333], 1, 1, 100, { dataDir: "/data", command: ["server", "-s3"], opsHours: 2, backup: "volume", diskGrowth: 1 }),
  // databases
  "postgres.self_hosted": {},
  "mysql.self_hosted": img("mysql:8.4", [3306], 2, 4, 100, { dataDir: "/var/lib/mysql", env: { MYSQL_ROOT_PASSWORD: "${MYSQL_ROOT_PASSWORD}", MYSQL_DATABASE: "app" }, backup: "mysqldump", opsHours: 4, healthcheck: "mysqladmin ping -h localhost" }),
  mariadb: img("mariadb:11.4", [3306], 2, 4, 100, { dataDir: "/var/lib/mysql", env: { MARIADB_ROOT_PASSWORD: "${MARIADB_ROOT_PASSWORD}", MARIADB_DATABASE: "app" }, backup: "mysqldump", opsHours: 4, healthcheck: "healthcheck.sh --connect" }),
  "timescaledb.self_hosted": img("timescale/timescaledb:latest-pg17", [5432], 2, 4, 200, { dataDir: "/var/lib/postgresql/data", env: { POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}" }, backup: "pg_dump", opsHours: 4, diskGrowth: 0.3, healthcheck: "pg_isready" }),
  "supabase.self_hosted": img("supabase/postgres:17.4.1.045", [5432], 2, 4, 100, { dataDir: "/var/lib/postgresql/data", env: { POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}" }, backup: "pg_dump", opsHours: 6, notes: "The full Supabase stack adds auth, storage, realtime and Kong (~10 containers, 4 GB+)." }),
  pocketbase: img("ghcr.io/muchobien/pocketbase:latest", [8090], 0.5, 0.25, 10, { dataDir: "/pb_data", backup: "volume", opsHours: 0.5 }),
  // caches
  valkey: {},
  "redis.self_hosted": img("redis:7.4-alpine", [6379], 1, 2, 4, { dataDir: "/data", backup: "redis", opsHours: 1, healthcheck: "redis-cli ping | grep -q PONG" }),
  dragonfly: img("docker.dragonflydb.io/dragonflydb/dragonfly:v1.30.0", [6379], 2, 4, 8, { dataDir: "/data", backup: "redis", opsHours: 1 }),
  memcached: img("memcached:1.6-alpine", [11211], 1, 1, 0, { backup: "none", opsHours: 0.25 }),
  // nosql
  "apache.cassandra": img("cassandra:5.0", [9042], 4, 8, 200, { dataDir: "/var/lib/cassandra", backup: "volume", opsHours: 10, diskGrowth: 1.2 }),
  scylladb: img("scylladb/scylla:2025.1", [9042], 4, 8, 200, { dataDir: "/var/lib/scylla", command: ["--smp", "2", "--developer-mode", "1"], backup: "volume", opsHours: 8, diskGrowth: 1.2 }),
  "mongodb.self_hosted": img("mongo:8.0", [27017], 2, 4, 100, { dataDir: "/data/db", env: { MONGO_INITDB_ROOT_USERNAME: "app", MONGO_INITDB_ROOT_PASSWORD: "${MONGO_PASSWORD}" }, backup: "mongodump", opsHours: 5, diskGrowth: 1 }),
  couchdb: img("couchdb:3.4", [5984], 1, 2, 50, { dataDir: "/opt/couchdb/data", env: { COUCHDB_USER: "app", COUCHDB_PASSWORD: "${COUCHDB_PASSWORD}" }, backup: "volume", opsHours: 3, diskGrowth: 1.5 }),
  aerospike: img("aerospike/aerospike-server:8.0", [3000], 4, 8, 100, { backup: "volume", opsHours: 6 }),
  "apache.hbase": img("harisekhon/hbase:2.1", [16010], 4, 8, 200, { backup: "volume", opsHours: 12, notes: "Needs HDFS and ZooKeeper in production." }),
  // real-time OLAP
  clickhouse: {},
  "apache.druid": img("apache/druid:33.0.0", [8888], 4, 16, 200, { opsHours: 10, backup: "volume", diskGrowth: 0.2, notes: "Druid's micro-quickstart runs all processes in one container." }),
  "apache.pinot": img("apachepinot/pinot:1.3.0", [9000], 4, 16, 200, { command: ["QuickStart", "-type", "EMPTY"], opsHours: 10, backup: "volume", diskGrowth: 0.2 }),
  starrocks: img("starrocks/allin1-ubuntu:3.5.0", [9030, 8030], 4, 16, 200, { opsHours: 8, backup: "volume", diskGrowth: 0.15 }),
  questdb: img("questdb/questdb:8.3.3", [9000, 8812, 9009], 2, 4, 100, { dataDir: "/var/lib/questdb", opsHours: 2, backup: "volume", diskGrowth: 0.3 }),
  // search
  elasticsearch: img("docker.elastic.co/elasticsearch/elasticsearch:8.18.2", [9200], 2, 4, 100, { dataDir: "/usr/share/elasticsearch/data", env: { "discovery.type": "single-node", ES_JAVA_OPTS: "-Xms2g -Xmx2g", ELASTIC_PASSWORD: "${ELASTIC_PASSWORD}" }, backup: "volume", opsHours: 6, diskGrowth: 1.3 }),
  opensearch: img("opensearchproject/opensearch:3.0.0", [9200], 2, 4, 100, { dataDir: "/usr/share/opensearch/data", env: { "discovery.type": "single-node", OPENSEARCH_JAVA_OPTS: "-Xms2g -Xmx2g", OPENSEARCH_INITIAL_ADMIN_PASSWORD: "${OPENSEARCH_PASSWORD}" }, backup: "volume", opsHours: 6, diskGrowth: 1.3 }),
  "apache.solr": img("solr:9.8", [8983], 2, 4, 50, { dataDir: "/var/solr", backup: "volume", opsHours: 5, diskGrowth: 1.3 }),
  meilisearch: img("getmeili/meilisearch:v1.15", [7700], 1, 2, 20, { dataDir: "/meili_data", env: { MEILI_MASTER_KEY: "${MEILI_MASTER_KEY}" }, backup: "volume", opsHours: 1, diskGrowth: 2 }),
  typesense: img("typesense/typesense:28.0", [8108], 1, 2, 20, { dataDir: "/data", command: ["--data-dir", "/data", "--api-key", "${TYPESENSE_API_KEY}"], backup: "volume", opsHours: 1, diskGrowth: 1.5 }),
  quickwit: img("quickwit/quickwit:0.8.2", [7280], 2, 4, 20, { dataDir: "/quickwit/qwdata", command: ["run"], backup: "none", opsHours: 2, diskGrowth: 0.2, notes: "Stores splits on object storage; local disk is cache." }),
  // vector
  milvus: img("milvusdb/milvus:v2.5.12", [19530], 2, 8, 50, { command: ["milvus", "run", "standalone"], dataDir: "/var/lib/milvus", backup: "volume", opsHours: 6, notes: "Standalone mode also needs etcd and MinIO." }),
  pgvector: img("pgvector/pgvector:pg17", [5432], 2, 4, 50, { dataDir: "/var/lib/postgresql/data", env: { POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}" }, backup: "pg_dump", opsHours: 3, healthcheck: "pg_isready" }),
  "qdrant.self_hosted": img("qdrant/qdrant:v1.14.1", [6333, 6334], 2, 4, 50, { dataDir: "/qdrant/storage", backup: "volume", opsHours: 2 }),
  "weaviate.self_hosted": img("cr.weaviate.io/semitechnologies/weaviate:1.30.0", [8080, 50051], 2, 8, 50, { dataDir: "/var/lib/weaviate", backup: "volume", opsHours: 3 }),
  "chroma.self_hosted": img("chromadb/chroma:latest", [8000], 1, 2, 20, { dataDir: "/data", backup: "volume", opsHours: 1 }),
  // query engines & orchestration
  trino: img("trinodb/trino:476", [8080], 4, 16, 10, { opsHours: 6 }),
  presto: img("prestodb/presto:0.292", [8080], 4, 16, 10, { opsHours: 6 }),
  "apache.airflow": {},
  dagster: img("ghcr.io/OWNER/dagster-code:latest", [3000], 2, 4, 10, { opsHours: 3, notes: "Build an image with your code location; dagster-webserver and dagster-daemon run from it." }),
  kestra: img("kestra/kestra:latest", [8080], 2, 4, 20, { command: ["server", "local"], dataDir: "/app/storage", opsHours: 2, backup: "volume" }),
  mage: img("mageai/mageai:latest", [6789], 2, 4, 10, { dataDir: "/home/src", opsHours: 2, backup: "volume" }),
  "k8s.cronjob": { notes: "Runs on the k3s/Kubernetes platform of the server." },
  "argo_workflows": img("quay.io/argoproj/workflow-controller:v3.6.7", [2746], 1, 1, 1, { opsHours: 3, notes: "Needs Kubernetes (k3s)." }),
  // BI
  superset: img("apache/superset:4.1.2", [8088], 2, 4, 5, { opsHours: 3, env: { SUPERSET_SECRET_KEY: "${SUPERSET_SECRET_KEY}" } }),
  metabase: img("metabase/metabase:latest", [3000], 2, 2, 5, { opsHours: 1.5, env: { MB_DB_TYPE: "postgres" } }),
  streamlit: img("ghcr.io/OWNER/streamlit-app:latest", [8501], 1, 1, 1, { opsHours: 0.5 }),
  redash: img("redash/redash:25.1.0", [5000], 1, 2, 2, { opsHours: 2 }),
  // serving
  feature_api: {},
  ml_model: { cpu: 2, memGb: 4, diskGb: 5 },
  data_product: {},
  // governance
  great_expectations: img("python:3.12-slim", [], 1, 2, 2, { opsHours: 0.5 }),
  "dbt.tests": {},
  presidio: img("mcr.microsoft.com/presidio-analyzer:latest", [3000], 2, 2, 2, { opsHours: 1 }),
  datahub: img("acryldata/datahub-gms:v1.1.0", [8080, 9002], 4, 16, 50, { opsHours: 8, backup: "volume", notes: "Needs MySQL, OpenSearch and Kafka; `datahub docker quickstart` brings ~10 containers." }),
  openmetadata: img("docker.getcollate.io/openmetadata/server:1.7.1", [8585], 2, 8, 20, { opsHours: 6, backup: "volume", notes: "Needs MySQL/Postgres and OpenSearch." }),
  marquez: img("marquezproject/marquez:0.51.1", [5000], 1, 1, 5, { opsHours: 1 }),
  prometheus: img("prom/prometheus:v3.4.0", [9090], 1, 2, 20, { dataDir: "/prometheus", opsHours: 0.5, backup: "none" }),
  // deploy platforms (installed on the server by the bootstrap, not as containers)
  "docker.compose": img("host:docker", [], 0, 0, 0, { hostAgent: true, opsHours: 0.5 }),
  coolify: img("host:coolify", [8000], 0.5, 1.5, 10, { hostAgent: true, public: true, opsHours: 1, notes: "Installed with the official script; it runs its own Traefik proxy on 80/443." }),
  dokploy: img("host:dokploy", [3000], 0.5, 1, 5, { hostAgent: true, public: true, opsHours: 1 }),
  caprover: img("host:caprover", [3000], 0.25, 0.5, 5, { hostAgent: true, public: true, opsHours: 1 }),
  dokku: img("host:dokku", [], 0.1, 0.25, 5, { hostAgent: true, opsHours: 1 }),
  kamal: img("host:kamal-proxy", [80, 443], 0.1, 0.1, 0, { hostAgent: true, public: true, opsHours: 0.5 }),
  portainer: img("portainer/portainer-ce:lts", [9443], 0.1, 0.25, 1, { dataDir: "/data", opsHours: 0.25 }),
  k3s: img("host:k3s", [6443], 0.5, 1.5, 10, { hostAgent: true, opsHours: 4 }),
  microk8s: img("host:microk8s", [16443], 0.5, 2, 10, { hostAgent: true, opsHours: 4 }),
  "docker.swarm": img("host:docker-swarm", [2377], 0.1, 0.25, 0, { hostAgent: true, opsHours: 1.5 }),
  nomad: img("host:nomad", [4646], 0.25, 0.5, 1, { hostAgent: true, opsHours: 3 }),
  // reverse proxies
  "nginx.proxy": img("nginx:1.28-alpine", [80, 443], 1, 0.25, 1, { public: true, opsHours: 0.75 }),
  traefik: img("traefik:v3.4", [80, 443], 1, 0.25, 1, { public: true, opsHours: 0.5, command: ["--providers.docker=true", "--providers.docker.exposedbydefault=false", "--entrypoints.web.address=:80", "--entrypoints.websecure.address=:443", "--certificatesresolvers.le.acme.tlschallenge=true", "--certificatesresolvers.le.acme.email=${ACME_EMAIL}", "--certificatesresolvers.le.acme.storage=/letsencrypt/acme.json"], dataDir: "/letsencrypt" }),
  haproxy: img("haproxy:3.2-alpine", [80, 443], 1, 0.25, 1, { public: true, opsHours: 1 }),
  envoy: img("envoyproxy/envoy:v1.34-latest", [10000], 1, 0.5, 1, { public: true, opsHours: 1.5 }),
  "cloudflare.tunnel": img("cloudflare/cloudflared:2025.5.0", [], 0.25, 0.1, 0, { command: ["tunnel", "--no-autoupdate", "run"], env: { TUNNEL_TOKEN: "${CLOUDFLARE_TUNNEL_TOKEN}" }, opsHours: 0.25, notes: "Outbound-only: no inbound ports need to be open." }),
  powerdns: img("powerdns/pdns-auth-49:latest", [53, 8081], 0.25, 0.25, 1, { public: true, opsHours: 1 }),
  // monitoring
  "grafana.oss": img("grafana/grafana:12.0.0", [3000], 0.5, 0.5, 2, { dataDir: "/var/lib/grafana", backup: "volume", opsHours: 0.25 }),
  "prometheus.self_hosted": img("prom/prometheus:v3.4.0", [9090], 0.5, 1, 15, { dataDir: "/prometheus", command: ["--config.file=/etc/prometheus/prometheus.yml", "--storage.tsdb.retention.time=30d"], opsHours: 0.5 }),
  victoriametrics: img("victoriametrics/victoria-metrics:v1.117.1", [8428], 1, 1, 50, { dataDir: "/victoria-metrics-data", command: ["-retentionPeriod=90d"], opsHours: 0.5 }),
  "loki.self_hosted": img("grafana/loki:3.5.0", [3100], 0.5, 1, 15, { dataDir: "/loki", opsHours: 0.5 }),
  uptime_kuma: img("louislam/uptime-kuma:1", [3001], 0.25, 0.25, 1, { dataDir: "/app/data", backup: "volume", opsHours: 0.25 }),
  gatus: img("twinproduction/gatus:v5.17.0", [8080], 0.1, 0.1, 0.5, { opsHours: 0.25 }),
  netdata: img("netdata/netdata:stable", [19999], 0.5, 0.5, 5, { opsHours: 0.25 }),
  beszel: img("henrygd/beszel:latest", [8090], 0.1, 0.1, 1, { dataDir: "/beszel_data", opsHours: 0.25 }),
  signoz: img("host:signoz", [8080], 2, 8, 50, { hostAgent: true, opsHours: 2, notes: "Installed from the SigNoz compose bundle (ClickHouse, OTel collector, query service)." }),
  glitchtip: img("glitchtip/glitchtip:v5.0", [8000], 1, 1, 5, { opsHours: 0.5, env: { SECRET_KEY: "${GLITCHTIP_SECRET_KEY}", DATABASE_URL: "${DATABASE_URL}" } }),
  "sentry.self_hosted": img("host:sentry", [9000], 4, 16, 50, { hostAgent: true, opsHours: 3, notes: "Installed with getsentry/self-hosted (~40 containers)." }),
  plausible: img("ghcr.io/plausible/community-edition:v3.0.1", [8000], 1, 2, 10, { opsHours: 0.5, env: { BASE_URL: "${PLAUSIBLE_URL}", SECRET_KEY_BASE: "${PLAUSIBLE_SECRET}" } }),
  umami: img("ghcr.io/umami-software/umami:postgresql-latest", [3000], 0.5, 0.5, 1, { opsHours: 0.25, env: { DATABASE_URL: "${DATABASE_URL}" } }),
  // security
  wireguard: img("host:wireguard", [51820], 0.1, 0.05, 0, { hostAgent: true, public: true, opsHours: 0.25 }),
  tailscale: img("tailscale/tailscale:stable", [], 0.1, 0.1, 0, { env: { TS_AUTHKEY: "${TS_AUTHKEY}", TS_STATE_DIR: "/var/lib/tailscale" }, dataDir: "/var/lib/tailscale", opsHours: 0.1 }),
  headscale: img("headscale/headscale:0.26.0", [8080], 0.1, 0.1, 1, { public: true, command: ["serve"], dataDir: "/var/lib/headscale", opsHours: 0.5 }),
  netbird: img("host:netbird", [443, 33073], 0.5, 0.5, 2, { hostAgent: true, public: true, opsHours: 0.5 }),
  crowdsec: img("crowdsecurity/crowdsec:v1.6.8", [8080], 0.25, 0.25, 1, { dataDir: "/var/lib/crowdsec/data", opsHours: 0.5 }),
  fail2ban: img("host:fail2ban", [], 0.05, 0.05, 0, { hostAgent: true, opsHours: 0.1 }),
  "vault.oss": img("hashicorp/vault:1.19", [8200], 0.5, 0.5, 2, { dataDir: "/vault/file", command: ["server"], backup: "volume", opsHours: 2 }),
  openbao: img("openbao/openbao:2.2.0", [8200], 0.5, 0.5, 2, { dataDir: "/openbao/file", command: ["server"], backup: "volume", opsHours: 2 }),
  infisical: img("infisical/infisical:latest", [8080], 1, 1, 2, { opsHours: 0.5, env: { ENCRYPTION_KEY: "${INFISICAL_ENCRYPTION_KEY}", AUTH_SECRET: "${INFISICAL_AUTH_SECRET}", DB_CONNECTION_URI: "${DATABASE_URL}" } }),
  keycloak: img("quay.io/keycloak/keycloak:26.2", [8080], 1, 1, 1, { command: ["start", "--optimized"], env: { KC_DB: "postgres", KC_BOOTSTRAP_ADMIN_USERNAME: "admin", KC_BOOTSTRAP_ADMIN_PASSWORD: "${KEYCLOAK_ADMIN_PASSWORD}" }, opsHours: 2 }),
  authentik: img("ghcr.io/goauthentik/server:2025.4", [9000, 9443], 1, 1, 2, { command: ["server"], env: { AUTHENTIK_SECRET_KEY: "${AUTHENTIK_SECRET_KEY}" }, opsHours: 1 }),
  authelia: img("authelia/authelia:4.39", [9091], 0.1, 0.1, 0.5, { dataDir: "/config", opsHours: 0.5 }),
  // devops
  gitea: img("gitea/gitea:1.24", [3000, 22], 0.5, 0.5, 20, { dataDir: "/data", backup: "volume", opsHours: 0.5 }),
  forgejo: img("codeberg.org/forgejo/forgejo:11", [3000, 22], 0.5, 0.5, 20, { dataDir: "/data", backup: "volume", opsHours: 0.5 }),
  "gitlab.ce": img("gitlab/gitlab-ce:18.0.0-ce.0", [80, 443, 22], 2, 6, 50, { dataDir: "/var/opt/gitlab", backup: "volume", opsHours: 3 }),
  woodpecker: img("woodpeckerci/woodpecker-server:v3", [8000], 0.5, 0.5, 5, { dataDir: "/var/lib/woodpecker", opsHours: 0.5 }),
  "docker.registry": img("registry:3", [5000], 0.25, 0.25, 50, { dataDir: "/var/lib/registry", backup: "volume", opsHours: 0.25 }),
  harbor: img("host:harbor", [443], 2, 4, 100, { hostAgent: true, opsHours: 1.5, notes: "Installed with the Harbor online installer (~10 containers)." }),
  n8n: img("docker.n8n.io/n8nio/n8n:latest", [5678], 0.5, 1, 5, { dataDir: "/home/node/.n8n", backup: "volume", opsHours: 0.5 }),
  // backups
  restic: {},
  borgmatic: img("ghcr.io/borgmatic-collective/borgmatic:2.0", [], 1, 1, 2, { oneshot: true, opsHours: 0.5 }),
  kopia: img("kopia/kopia:0.20", [51515], 1, 1, 2, { oneshot: true, opsHours: 0.5 }),
  pgbackrest: img("host:pgbackrest", [], 1, 1, 2, { hostAgent: true, oneshot: true, opsHours: 1 }),
  walg: img("host:wal-g", [], 1, 0.5, 1, { hostAgent: true, oneshot: true, opsHours: 1 }),
  litestream: img("litestream/litestream:0.3.13", [], 0.1, 0.1, 0, { command: ["replicate"], opsHours: 0.25 }),
  rclone: img("rclone/rclone:1.69", [], 0.5, 0.25, 0, { oneshot: true, opsHours: 0.25 }),
  velero: img("velero/velero:v1.16.0", [], 0.5, 0.5, 0, { opsHours: 1, notes: "Runs inside Kubernetes (k3s)." }),
};

export type ProfileOverride = Override;

/**
 * The profile a component runs with on a server: preset override over base profile. Managed products have none.
 * Universal params (hostCpu/hostMemory/hostDisk) override the footprint.
 */
export function selfHostProfile(typeId: string, presetId: string | undefined, presetCloud: string | undefined, baseProfile: SelfHostProfile | undefined): SelfHostProfile | undefined {
  const over = presetId ? PRESET_PROFILES[presetId] : undefined;
  if (presetId && presetCloud !== "self" && !over) return undefined;
  if (!baseProfile && !over?.image) return undefined;
  const base: SelfHostProfile = baseProfile ?? { image: over!.image!, ports: [], resources: fixed(1, 1, 1), opsHours: 1 };
  if (!over) return base;
  const { cpu, memGb, diskGb, gpuGb, resources, ...rest } = over;
  const res =
    resources ??
    (cpu !== undefined || memGb !== undefined || diskGb !== undefined || gpuGb !== undefined
      ? (p: Params) => {
          const b = base.resources(p);
          return { cpu: cpu ?? b.cpu, memGb: memGb ?? b.memGb, diskGb: diskGb ?? b.diskGb, ...(gpuGb ?? b.gpuGb ? { gpuGb: gpuGb ?? b.gpuGb } : {}) };
        }
      : base.resources);
  void typeId;
  return { ...base, ...rest, resources: res };
}
