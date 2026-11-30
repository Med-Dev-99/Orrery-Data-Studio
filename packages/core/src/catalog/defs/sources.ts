import { defineType, fm, keyParams, num, sourceTrafficParams } from "../common";
import type { ComponentType } from "../types";

export const sourceTypes: ComponentType[] = [
  defineType({
    type: "source.events",
    family: "source",
    kind: "source",
    title: "Application events",
    description: "Clickstream / product events sent by web and mobile SDKs or backend services.",
    examples: ["Segment", "Snowplow", "RudderStack", "custom SDK"],
    icon: "smartphone",
    params: [
      { key: "rate", label: "Average rate", kind: "rate", default: "5k/s", description: "Average events per second over a day." },
      { key: "recordSize", label: "Event size", kind: "size", default: "1KB", description: "Average serialized event size." },
      {
        key: "clientBuffer",
        label: "Producer buffer",
        kind: "duration",
        default: "60s",
        description: "How long SDKs/collectors can hold events while ingestion pushes back before dropping them.",
      },
      ...sourceTrafficParams({ profile: "diurnal", peakToAvg: 1.8, peakHour: 20, burstiness: 0.15 }),
      ...keyParams("2M", 0.8),
    ],
    failureModes: [
      fm("producer-buffer-overflow", "Producer buffer overflow", "Events dropped at the edge while ingestion is slow or down", "Size the ingestion tier for peak, add a durable buffer (Kafka/Kinesis) closer to producers"),
      fm("traffic-spike", "Traffic spike", "Sudden multiple of normal traffic (campaigns, outages elsewhere)", "Autoscaling with headroom, load shedding of non-critical events"),
    ],
    model: {
      source: {
        rate: (p) => num(p, "rate"),
        recordSize: (p) => num(p, "recordSize", 1000),
        mode: () => "push",
        inbound: true,
        bufferSeconds: (p) => num(p, "clientBuffer", 60),
      },
    },
  }),
  defineType({
    type: "source.iot",
    family: "source",
    kind: "source",
    title: "IoT devices",
    description: "Fleet of devices publishing telemetry at a fixed interval (MQTT, HTTP).",
    examples: ["AWS IoT Core", "MQTT brokers", "vehicles", "sensors"],
    icon: "cpu",
    params: [
      { key: "devices", label: "Devices", kind: "number", default: "100k", description: "Number of active devices." },
      { key: "messageInterval", label: "Message interval", kind: "duration", default: "10s", description: "Each device sends one message per interval." },
      { key: "recordSize", label: "Message size", kind: "size", default: "300B", description: "Average telemetry message size." },
      {
        key: "clientBuffer",
        label: "On-device buffer",
        kind: "duration",
        default: "1h",
        description: "How long devices can buffer telemetry offline before overwriting it.",
      },
      ...sourceTrafficParams({ profile: "constant", peakToAvg: 1.2, peakHour: 12, burstiness: 0.05 }),
      ...keyParams("100k", 0),
    ],
    failureModes: [
      fm("reconnect-storm", "Reconnect storm", "After a network blip all devices reconnect and flush buffers at once", "Jittered reconnects, ingestion sized for flush bursts"),
    ],
    model: {
      source: {
        rate: (p) => num(p, "devices") / Math.max(0.001, num(p, "messageInterval", 10)),
        recordSize: (p) => num(p, "recordSize", 300),
        mode: () => "push",
        inbound: true,
        bufferSeconds: (p) => num(p, "clientBuffer", 3600),
      },
    },
  }),
  defineType({
    type: "source.cdc",
    family: "source",
    kind: "source",
    title: "Database change stream",
    description: "Row changes captured from an OLTP database log (Postgres WAL, MySQL binlog). The WAL is the buffer.",
    examples: ["PostgreSQL", "MySQL", "SQL Server", "Oracle"],
    icon: "database-zap",
    params: [
      { key: "rate", label: "Change rate", kind: "rate", default: "2k/s", description: "Average row changes per second." },
      { key: "recordSize", label: "Change event size", kind: "size", default: "800B", description: "Average change event size (before/after images)." },
      {
        key: "walRetention",
        label: "WAL retention budget",
        kind: "duration",
        default: "6h",
        description:
          "How long the database can retain unread log before disk pressure forces dropping the replication slot (data loss and a full re-snapshot).",
      },
      ...sourceTrafficParams({ profile: "business_hours", peakToAvg: 1.6, peakHour: 14, burstiness: 0.3 }),
      ...keyParams("10M", 0.3),
    ],
    failureModes: [
      fm("replication-slot-lag", "Replication slot lag", "WAL grows on the primary while CDC is slow; disk fills", "Alert on slot lag, size CDC for peak write rate, cap WAL retention"),
      fm("snapshot-storm", "Re-snapshot", "Slot dropped after a long outage; full table re-snapshot hammers the DB", "Keep consumer outages shorter than WAL retention"),
    ],
    model: {
      source: {
        rate: (p) => num(p, "rate"),
        recordSize: (p) => num(p, "recordSize", 800),
        mode: () => "push",
        bufferSeconds: (p) => num(p, "walRetention", 21600),
      },
    },
  }),
  defineType({
    type: "source.saas_api",
    family: "source",
    kind: "source",
    title: "SaaS application",
    description: "Records changing in a SaaS tool. They stay in the SaaS until an ELT job extracts them through its rate-limited API.",
    examples: ["Salesforce", "HubSpot", "Stripe", "Zendesk", "Shopify"],
    icon: "cloud",
    params: [
      { key: "changesPerDay", label: "Changed records per day", kind: "number", default: "2M", description: "Records created or updated per day." },
      { key: "recordSize", label: "Record size", kind: "size", default: "2KB", description: "Average record payload." },
      ...sourceTrafficParams({ profile: "business_hours", peakToAvg: 2, peakHour: 15, burstiness: 0.2 }),
      ...keyParams("5M", 0.4),
    ],
    failureModes: [
      fm("api-quota", "API quota exhausted", "Extraction slows or stops when the daily/second API quota is consumed", "Incremental syncs, bulk APIs, quota monitoring"),
    ],
    model: {
      source: {
        rate: (p) => num(p, "changesPerDay") / 86400,
        recordSize: (p) => num(p, "recordSize", 2000),
        mode: () => "push",
        // Data waits inside the SaaS application: effectively unbounded.
        bufferSeconds: () => 30 * 86400,
      },
    },
  }),
  defineType({
    type: "source.files",
    family: "source",
    kind: "source",
    title: "File drops",
    description: "Batch files delivered on a schedule (partner exports, SFTP, nightly dumps).",
    examples: ["SFTP", "S3 drop zone", "CSV/Parquet exports"],
    icon: "file-input",
    params: [
      { key: "volume", label: "Volume per drop", kind: "size", default: "50GB", description: "Bytes delivered per drop." },
      { key: "recordSize", label: "Row size", kind: "size", default: "500B", description: "Average row size." },
      { key: "every", label: "Period", kind: "duration", default: "1d", description: "Time between drops." },
      { key: "at", label: "Arrival time", kind: "time", default: "01:00", description: "Time of day the drop lands (for daily periods)." },
    ],
    failureModes: [fm("late-file", "Late or missing file", "Downstream jobs run on stale or partial data", "Sensors on file arrival, freshness SLOs")],
    model: {
      source: {
        rate: (p) => num(p, "volume") / Math.max(1, num(p, "recordSize", 500)) / Math.max(1, num(p, "every", 86400)),
        recordSize: (p) => num(p, "recordSize", 500),
        mode: () => "drop",
        drop: (p) => ({
          every: Math.max(60, num(p, "every", 86400)),
          at: num(p, "at", 3600),
          records: num(p, "volume") / Math.max(1, num(p, "recordSize", 500)),
        }),
        bufferSeconds: () => 30 * 86400,
      },
    },
  }),
];
