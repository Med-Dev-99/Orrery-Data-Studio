/** Display names for the bundled examples (the YAML `name` is a slug). Shared by the studio and the landing facts. */
export const TEMPLATE_META: Record<string, { title: string; tag: string }> = {
  "realtime-fraud": { title: "Real-time fraud detection", tag: "Streaming" },
  "selfhosted-saas": { title: "Self-hosted SaaS on three VPS", tag: "Self-hosting" },
  "batch-elt": { title: "Batch ELT into Snowflake", tag: "Batch" },
  "cdc-lakehouse": { title: "CDC into an Iceberg lakehouse", tag: "Lakehouse" },
  "iot-telemetry": { title: "Vehicle telemetry at 40k msg/s", tag: "IoT" },
  "llm-enrichment": { title: "LLM ticket enrichment", tag: "AI" },
};

export const TEMPLATE_ORDER = ["realtime-fraud", "selfhosted-saas", "batch-elt", "cdc-lakehouse", "iot-telemetry", "llm-enrichment"];
