import { HOURS_PER_MONTH, priceOf } from "../prices";
import { containerHourly, costFactorParam, defineType, fm, num, serverParams, str } from "../common";
import type { ComponentType, ParamDef } from "../types";

const valueParam: ParamDef = {
  key: "valuePerHour",
  label: "Business value per hour",
  kind: "number",
  default: 0,
  min: 0,
  description: "USD lost per hour this consumer is down or stale (used for blast-radius estimates).",
};

export const servingTypes: ComponentType[] = [
  defineType({
    type: "serving.bi_dashboard",
    family: "serving",
    kind: "sink",
    title: "BI dashboards",
    description: "Dashboards and ad-hoc analysis. Users generate query load on a warehouse during their active hours, keeping it awake and competing with transforms.",
    examples: ["Looker", "Tableau", "Power BI", "Superset", "Metabase", "Lightdash"],
    icon: "layout-dashboard",
    params: [
      { key: "warehouse", label: "Warehouse", kind: "ref", default: "", refFamily: ["warehouse"], description: "Warehouse that serves dashboard queries (optional)." },
      { key: "users", label: "Active users", kind: "number", default: 200, description: "People using dashboards on a typical day." },
      { key: "queriesPerUserHour", label: "Queries per user-hour", kind: "number", default: 4, description: "Queries each active user triggers per hour (tiles × refreshes)." },
      { key: "queryScan", label: "Bytes scanned per query", kind: "size", default: "300MB", uncertainty: 0.5, description: "Average data scanned by a dashboard query." },
      { key: "cacheHitRate", label: "Cache hit rate", kind: "ratio", default: 0.3, description: "Share of queries served from result caches." },
      { key: "activeProfile", label: "Activity profile", kind: "enum", default: "business_hours", options: ["business_hours", "diurnal", "constant"], description: "When users are active." },
      { key: "licensePerUser", label: "Licence per user-month", kind: "number", default: 0, min: 0, description: "USD per active user per month (viewer/creator seats). 0 = open source or priced elsewhere." },
      valueParam,
      costFactorParam,
    ],
    failureModes: [
      fm("stale-dashboards", "Stale dashboards", "Numbers lag behind reality after upstream delays", "Freshness SLOs and banners on stale data"),
      fm("slow-dashboards", "Slow dashboards", "Queries queue behind transformations on a shared warehouse", "Dedicated BI warehouse, aggregates, caching"),
    ],
    model: {
      capacity: () => ({ recordsPerSec: 1e12, servers: 1, serviceTime: 0, limitedBy: "not limiting" }),
      latency: () => ({ mean: 0, cv: 0 }),
      hourly: (p) => (num(p, "users", 200) * num(p, "licensePerUser", 0)) / HOURS_PER_MONTH,
      queries: {
        poolParam: "warehouse",
        queriesPerSec: (p) => (num(p, "users", 200) * num(p, "queriesPerUserHour", 4) * (1 - num(p, "cacheHitRate", 0.3))) / 3600,
        scanBytes: (p) => num(p, "queryScan", 1e9),
        profile: (p) => str(p, "activeProfile", "business_hours"),
      },
    },
  }),
  defineType({
    type: "serving.reverse_etl",
    family: "serving",
    kind: "server",
    title: "Reverse ETL",
    description: "Syncs modelled data back into SaaS tools, bounded by the destination API rate limit.",
    examples: ["Hightouch", "Census", "custom syncs"],
    icon: "send",
    external: true,
    params: [
      { key: "destinationRateLimit", label: "Destination API limit", kind: "rate", default: "10/s", description: "Requests per second the destination accepts." },
      { key: "recordsPerRequest", label: "Records per request", kind: "integer", default: 200, min: 1, description: "Records per bulk request." },
      { key: "syncInterval", label: "Sync interval", kind: "duration", default: "1h", description: "Records wait up to one interval before being synced." },
      { key: "latency", label: "Request latency", kind: "duration", default: "1s", description: "Destination API latency." },
      { key: "dpa", label: "Data processing agreement", kind: "boolean", default: true, description: "A DPA covers personal data sent to the destination." },
      valueParam,
      ...serverParams({ buffer: "1h" }),
    ],
    failureModes: [fm("destination-limit", "Destination rate limits", "Syncs take longer than their interval", "Sync only changed rows, bulk APIs")],
    priceKeys: ["reverse_etl.per_million_rows"],
    model: {
      capacity: (p) => {
        const rpr = Math.max(1, num(p, "recordsPerRequest", 200));
        const cap = num(p, "destinationRateLimit", 10) * rpr;
        const lat = Math.max(0.01, num(p, "latency", 1));
        return { recordsPerSec: cap, servers: Math.max(1, Math.round(num(p, "destinationRateLimit", 10) * lat)), serviceTime: lat, jobSize: rpr, limitedBy: "destination API limit" };
      },
      latency: (p) => ({ mean: num(p, "latency", 1), cv: 0.5, batchWindow: num(p, "syncInterval", 3600) }),
      usage: (_p, u) => (u.records / 1e6) * priceOf("reverse_etl.per_million_rows", u.prices),
    },
  }),
  defineType({
    type: "serving.alerts",
    family: "serving",
    kind: "sink",
    title: "Alerts / notifications",
    description: "Real-time notifications (fraud alerts, ops pages, webhooks). Usually latency-critical and rate limited.",
    examples: ["PagerDuty", "Slack", "webhooks", "push notifications"],
    icon: "bell-ring",
    external: true,
    params: [
      { key: "rateLimit", label: "Rate limit", kind: "rate", default: "100/s", description: "Notifications per second accepted." },
      { key: "latency", label: "Delivery latency", kind: "duration", default: "300ms", description: "Delivery latency of the notification channel." },
      { key: "dpa", label: "Data processing agreement", kind: "boolean", default: true, description: "A DPA covers personal data in notifications." },
      { key: "pricePerMessage", label: "Price per message", kind: "number", default: 0, min: 0, description: "USD per notification delivered (SMS, email, push). 0 = flat-priced channel." },
      valueParam,
      ...serverParams({ buffer: "30s" }),
    ],
    failureModes: [fm("alert-storm", "Alert storm", "Rate limits delay critical alerts during incidents", "Deduplicate and group alerts upstream")],
    model: {
      capacity: (p) => {
        const cap = num(p, "rateLimit", 100);
        const lat = Math.max(0.01, num(p, "latency", 0.3));
        return { recordsPerSec: cap, servers: Math.max(1, Math.round(cap * lat)), serviceTime: lat, limitedBy: "channel rate limit" };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.3), cv: 0.5 }),
      usage: (p, u) => u.records * num(p, "pricePerMessage", 0),
    },
  }),
  defineType({
    type: "serving.app",
    family: "serving",
    kind: "sink",
    title: "Downstream application",
    description: "Any consumer of the data product (ML models, product features, partner feeds). Use it as the target of latency and freshness SLOs.",
    examples: ["ML inference", "feature API", "partner feed", "data product"],
    icon: "app-window",
    params: [
      { key: "capacity", label: "Ingest capacity", kind: "rate", default: "0", description: "Records/s it can absorb (0 = not limiting)." },
      { key: "latency", label: "Processing latency", kind: "duration", default: "10ms", description: "Latency inside the application." },
      valueParam,
      ...serverParams({ buffer: "30s" }),
    ],
    model: {
      capacity: (p) => {
        const cap = num(p, "capacity", 0);
        return cap > 0
          ? { recordsPerSec: cap, servers: 8, serviceTime: 8 / cap, limitedBy: "application capacity" }
          : { recordsPerSec: 1e12, servers: 1, serviceTime: 0, limitedBy: "not limiting" };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.01), cv: 0.5 }),
    },
  }),
  defineType({
    type: "governance.pii_masking",
    family: "governance",
    kind: "server",
    title: "PII masking / tokenization",
    description: "Pseudonymises personal data in flight (tokenization, hashing, format-preserving encryption). Downstream data is no longer directly identifying.",
    examples: ["HashiCorp Vault transform", "Microsoft Presidio", "Protegrity", "custom UDFs"],
    icon: "shield-check",
    masksPii: true,
    params: [
      { key: "replicas", label: "Replicas", kind: "integer", default: 2, min: 1, description: "Service replicas.", tunable: { min: 1, max: 50, step: 1 } },
      { key: "throughputPerReplica", label: "Throughput per replica", kind: "rate", default: "20k/s", uncertainty: 0.3, description: "Records/s per replica." },
      { key: "latency", label: "Latency", kind: "duration", default: "3ms", description: "Per-record latency." },
      { key: "method", label: "Method", kind: "enum", default: "tokenize", options: ["tokenize", "hash", "mask", "encrypt"], description: "Technique (tokenization keeps joinability)." },
      ...serverParams({ buffer: "10s" }),
    ],
    failureModes: [fm("vault-outage", "Token vault outage", "The whole pipeline stops when tokenization is unavailable", "Highly available vault, local caching of tokens")],
    priceKeys: ["pii.tokenization.per_million", "aws.fargate.vcpu_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "replicas", 2)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "replicas", 2));
        const per = num(p, "throughputPerReplica", 20000);
        return { recordsPerSec: n * per, servers: n * 4, serviceTime: 4 / per, perInstance: per, instances: n, limitedBy: `${n} replica(s)` };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.003), cv: 0.5 }),
      hourly: (_p, s) => s.instances * containerHourly(1, 2, priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices)),
      usage: (_p, u) => (u.records / 1e6) * priceOf("pii.tokenization.per_million", u.prices),
    },
  }),
  defineType({
    type: "governance.dq_check",
    family: "governance",
    kind: "server",
    title: "Data quality gate",
    description: "Validates records against a contract (schema, ranges, nulls). Failing records go to the errors port (quarantine) instead of polluting downstream.",
    examples: ["Great Expectations", "Soda", "dbt tests", "schema registry validation"],
    icon: "badge-check",
    ports: ["errors"],
    params: [
      { key: "replicas", label: "Replicas", kind: "integer", default: 2, min: 1, description: "Validator replicas.", tunable: { min: 1, max: 50, step: 1 } },
      { key: "throughputPerReplica", label: "Throughput per replica", kind: "rate", default: "50k/s", uncertainty: 0.3, description: "Records/s per replica." },
      { key: "latency", label: "Latency", kind: "duration", default: "5ms", description: "Validation latency." },
      ...serverParams({ buffer: "10s", errorRate: 0.005 }),
    ],
    failureModes: [fm("silent-bad-data", "Silent bad data", "Invalid records dropped or passed through unnoticed", "Quarantine errors, alert on error rate")],
    priceKeys: ["aws.fargate.vcpu_hour"],
    model: {
      instances: (p) => Math.max(1, num(p, "replicas", 2)),
      capacity: (p, env) => {
        const n = env.instances ?? Math.max(1, num(p, "replicas", 2));
        const per = num(p, "throughputPerReplica", 50000);
        return { recordsPerSec: n * per, servers: n * 4, serviceTime: 4 / per, perInstance: per, instances: n, limitedBy: `${n} replica(s)` };
      },
      latency: (p) => ({ mean: num(p, "latency", 0.005), cv: 0.5 }),
      hourly: (_p, s) => s.instances * containerHourly(1, 2, priceOf("aws.fargate.vcpu_hour", s.prices), priceOf("aws.fargate.gb_hour", s.prices)),
    },
  }),
  defineType({
    type: "governance.catalog",
    family: "governance",
    kind: "pool",
    title: "Catalog / observability platform",
    description:
      "Control-plane service outside the data path: data catalogs, lineage, data observability, consent management and monitoring. It moves no records, so it only contributes cost (platform fee) and governance context.",
    examples: ["DataHub", "OpenMetadata", "Atlan", "Collibra", "Unity Catalog", "Monte Carlo", "Datadog", "OneTrust"],
    icon: "library",
    params: [
      {
        key: "role",
        label: "Role",
        kind: "enum",
        default: "catalog",
        options: ["catalog", "lineage", "observability", "monitoring", "consent", "access_control"],
        description: "What the platform does (documentation only).",
      },
      { key: "assets", label: "Assets tracked", kind: "number", default: 500, description: "Tables, dashboards and pipelines under management (documentation and sizing only)." },
      { key: "selfHostedNodes", label: "Self-hosted nodes", kind: "integer", default: 0, min: 0, description: "Nodes you run for an open-source deployment (0 = SaaS, priced by the platform fee).", tunable: { min: 0, max: 12, step: 1 } },
      costFactorParam,
    ],
    failureModes: [fm("stale-metadata", "Stale metadata", "Lineage and ownership drift from reality when ingestion jobs fail", "Monitor metadata ingestion, emit OpenLineage from pipelines")],
    priceKeys: ["aws.fargate.vcpu_hour", "aws.fargate.gb_hour"],
    model: {
      poolHourly: (p, prices) => Math.max(0, num(p, "selfHostedNodes", 0)) * containerHourly(2, 8, priceOf("aws.fargate.vcpu_hour", prices), priceOf("aws.fargate.gb_hour", prices)),
    },
  }),
];
