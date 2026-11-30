import { z } from "zod";

const numOrStr = z.union([z.number(), z.string()]);
const scalar = z.union([z.number(), z.string(), z.boolean()]);

export const uncertainParamSchema = z
  .object({
    value: numOrStr.optional(),
    uncertainty: numOrStr.optional(),
    low: numOrStr.optional(),
    mode: numOrStr.optional(),
    high: numOrStr.optional(),
    calibrated: z.boolean().optional(),
  })
  .strict();

export const dataSchema = z
  .object({
    classification: z.enum(["public", "internal", "confidential", "pii", "sensitive"]).optional(),
    residency: z.string().optional(),
    retention: numOrStr.optional(),
    contains: z.array(z.string()).optional(),
  })
  .strict();

export const componentSchema = z
  .object({
    type: z.string().min(1),
    label: z.string().optional(),
    params: z.record(z.string(), z.union([scalar, uncertainParamSchema])).optional(),
    data: dataSchema.optional(),
    region: z.string().optional(),
    az: z.string().optional(),
    azs: z.number().int().min(1).max(6).optional(),
    host: z.string().optional(),
    resourceIds: z.array(z.string()).optional(),
    tags: z.record(z.string(), z.string()).optional(),
    notes: z.string().optional(),
  })
  .strict();

export const flowSchema = z.union([
  z.string(),
  z
    .object({
      from: z.string(),
      to: z.string(),
      fraction: numOrStr.optional(),
      weight: z.number().optional(),
      latency: numOrStr.optional(),
      label: z.string().optional(),
      crossAz: z.boolean().optional(),
      crossRegion: z.boolean().optional(),
    })
    .strict(),
]);

export const sloSchema = z
  .object({
    type: z.enum(["latency", "freshness", "deadline", "data_loss", "cost", "availability", "query_latency"]),
    from: z.string().optional(),
    to: z.string().optional(),
    target: z.string().optional(),
    percentile: z.string().optional(),
    threshold: numOrStr.optional(),
    max: numOrStr.optional(),
    by: z.string().optional(),
    budget: numOrStr.optional(),
    min: numOrStr.optional(),
    description: z.string().optional(),
  })
  .strict();

export const trafficSchema = z
  .object({
    profile: z.enum(["constant", "diurnal", "business_hours", "weekly", "ramp", "replay"]).optional(),
    multiplier: numOrStr.optional(),
    peakToAvg: z.number().optional(),
    peakHour: z.number().optional(),
    rampTo: z.number().optional(),
    burstiness: numOrStr.optional(),
    spikes: z
      .array(z.object({ at: numOrStr, duration: numOrStr, factor: z.number(), ramp: numOrStr.optional() }).strict())
      .optional(),
    series: z.array(z.tuple([numOrStr, z.number()])).optional(),
  })
  .strict();

export const incidentSchema = z
  .object({
    type: z.enum(["outage", "degradation", "capacity_cut", "az_outage", "upstream_delay", "poison_messages", "schema_drift", "rate_limit_cut", "hot_key"]),
    target: z.string().optional(),
    az: z.string().optional(),
    at: numOrStr,
    duration: numOrStr.optional(),
    factor: numOrStr.optional(),
    fraction: numOrStr.optional(),
    keyShare: numOrStr.optional(),
    description: z.string().optional(),
  })
  .strict();

export const scenarioSchema = z
  .object({
    description: z.string().optional(),
    horizon: numOrStr.optional(),
    tick: numOrStr.optional(),
    seed: z.number().optional(),
    traffic: trafficSchema.optional(),
    sources: z.record(z.string(), trafficSchema).optional(),
    incidents: z.array(incidentSchema).optional(),
    growth: numOrStr.optional(),
    months: z.number().optional(),
  })
  .strict();

export const settingsSchema = z
  .object({
    currency: z.string().optional(),
    fx: z.number().positive().optional(),
    region: z.string().optional(),
    horizon: numOrStr.optional(),
    tick: numOrStr.optional(),
    seed: z.number().optional(),
    headroom: numOrStr.optional(),
    labourRate: z.number().min(0).optional(),
    units: z.record(z.string(), numOrStr).optional(),
    prices: z.record(z.string(), z.number()).optional(),
  })
  .strict();

export const architectureSchema = z
  .object({
    version: z.number().optional(),
    name: z.string().min(1),
    description: z.string().optional(),
    owner: z.string().optional(),
    settings: settingsSchema.optional(),
    components: z.record(z.string(), componentSchema),
    flows: z.array(flowSchema).optional(),
    slos: z.record(z.string(), sloSchema).optional(),
    scenarios: z.record(z.string(), scenarioSchema).optional(),
    layout: z.record(z.string(), z.object({ x: z.number(), y: z.number() })).optional(),
    notes: z
      .record(
        z.string(),
        z
          .object({
            text: z.string(),
            x: z.number(),
            y: z.number(),
            width: z.number().positive().optional(),
            height: z.number().positive().optional(),
            color: z.enum(["yellow", "blue", "green", "pink", "gray"]).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

/** JSON Schema for editors (YAML language server) and AI agents. */
export function architectureJsonSchema(): unknown {
  return z.toJSONSchema(architectureSchema, { target: "draft-2020-12" });
}
