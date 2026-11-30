import type { ArchitectureSpec, ComponentSpec, FlowSpec } from "@preflight/core";
import { safeId, type ImportResult } from "./dbt";

export interface OpenLineageDataset {
  namespace: string;
  name: string;
}

export interface OpenLineageEvent {
  eventType?: "START" | "RUNNING" | "COMPLETE" | "FAIL" | "ABORT" | "OTHER";
  eventTime: string;
  run: { runId: string };
  job: { namespace: string; name: string };
  inputs?: OpenLineageDataset[];
  outputs?: OpenLineageDataset[];
}

/** Parses JSON array or JSON-lines OpenLineage exports. */
export function parseOpenLineage(text: string): OpenLineageEvent[] {
  const t = text.trim();
  if (t.startsWith("[")) return JSON.parse(t) as OpenLineageEvent[];
  return t
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as OpenLineageEvent);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

/**
 * Jobs become batch jobs (durations from START→COMPLETE, schedule from the cadence of starts), datasets become
 * tables or object storage, and datasets nobody produces get an assumed loader.
 */
export function importOpenLineage(events: OpenLineageEvent[]): ImportResult {
  const warnings: string[] = [];
  const components: Record<string, ComponentSpec> = {};
  const flows = new Set<string>();
  const used = new Set<string>();
  const claim = (base: string) => {
    let id = safeId(base);
    for (let i = 2; used.has(id); i++) id = `${safeId(base)}_${i}`;
    used.add(id);
    return id;
  };
  const jobIds = new Map<string, string>();
  const dsIds = new Map<string, string>();
  const runs = new Map<string, { job: string; start?: number; end?: number; failed?: boolean }>();
  const produced = new Set<string>();
  const dsKey = (d: OpenLineageDataset) => `${d.namespace}|${d.name}`;
  const jobKey = (e: OpenLineageEvent) => `${e.job.namespace}|${e.job.name}`;
  const ensureDataset = (d: OpenLineageDataset) => {
    const k = dsKey(d);
    if (dsIds.has(k)) return dsIds.get(k)!;
    const id = claim(d.name.split(/[./]/).filter(Boolean).slice(-2).join("_") || "dataset");
    dsIds.set(k, id);
    const objectStore = /^(s3|gs|abfss?|file):\/\//.test(d.namespace);
    components[id] = objectStore ? { type: "storage.s3", label: `${d.namespace}/${d.name}` } : { type: "storage.warehouse_table", label: d.name, params: { platform: /bigquery/.test(d.namespace) ? "bigquery" : "snowflake" } };
    return id;
  };
  for (const e of events) {
    if (!e?.job?.name || !e.run?.runId) continue;
    const jk = jobKey(e);
    if (!jobIds.has(jk)) {
      const id = claim(e.job.name.split(".").pop() ?? e.job.name);
      jobIds.set(jk, id);
      const dbtLike = /dbt/i.test(e.job.namespace) || /^model\./.test(e.job.name);
      components[id] = dbtLike ? { type: "batch.dbt_model", label: e.job.name, params: { warehouse: "warehouse", materialization: "table" } } : { type: "batch.spark", label: e.job.name, params: {} };
    }
    const job = jobIds.get(jk)!;
    const t = Date.parse(e.eventTime) / 1000;
    const r = runs.get(e.run.runId) ?? { job };
    if (e.eventType === "START") r.start = Math.min(r.start ?? t, t);
    if (e.eventType === "COMPLETE") r.end = t;
    if (e.eventType === "FAIL" || e.eventType === "ABORT") {
      r.end = t;
      r.failed = true;
    }
    runs.set(e.run.runId, r);
    for (const i of e.inputs ?? []) flows.add(`${ensureDataset(i)} -> ${job}`);
    for (const o of e.outputs ?? []) {
      const id = ensureDataset(o);
      produced.add(id);
      flows.add(`${job} -> ${id}`);
    }
  }
  if (Object.values(components).some((c) => c.type === "batch.dbt_model")) {
    components.warehouse = { type: "warehouse.snowflake", label: "warehouse (assumed)", params: { size: "M" } };
    warnings.push("dbt-like jobs found: added an assumed Snowflake warehouse (size M).");
  }
  // Durations and schedules.
  for (const [, jobId] of jobIds) {
    const rs = [...runs.values()].filter((r) => r.job === jobId);
    const durations = rs.filter((r) => r.start !== undefined && r.end !== undefined && !r.failed).map((r) => r.end! - r.start!);
    const starts = rs.map((r) => r.start).filter((x): x is number => x !== undefined).sort((a, b) => a - b);
    const c = components[jobId];
    const p = { ...(c.params ?? {}) } as Record<string, string | number | boolean>;
    if (durations.length) {
      if (c.type === "batch.dbt_model") {
        p.baseDuration = `${median(durations).toFixed(0)}s`;
        p.observedOn = "M";
      } else p.startup = "60s";
    }
    const failures = rs.filter((r) => r.failed).length;
    if (rs.length >= 3) p.failureRate = Number((failures / rs.length).toFixed(3));
    if (starts.length >= 2) {
      const gaps = starts.slice(1).map((s, i) => s - starts[i]);
      const gap = median(gaps);
      const every = gap > 20 * 3600 ? 86400 : gap > 50 * 60 ? 3600 : Math.max(300, Math.round(gap / 300) * 300);
      const first = new Date(starts[0] * 1000);
      if (every === 86400) p.schedule = `${first.getUTCMinutes()} ${first.getUTCHours()} * * *`;
      else if (every === 3600) p.schedule = `${first.getUTCMinutes()} * * * *`;
      else p.schedule = `every ${Math.round(every / 60)}m`;
    }
    components[jobId] = { ...c, params: p };
  }
  // Roots: datasets nobody produces get an assumed loader so data flows.
  for (const [, id] of dsIds) {
    if (produced.has(id)) continue;
    const src = claim(`${id}_loads`);
    components[src] = { type: "source.events", label: `Loads into ${components[id].label}`, params: { rate: "10/s", profile: "constant" }, notes: "Assumed volume: set the real ingestion rate." };
    flows.add(`${src} -> ${id}`);
  }
  // Jobs downstream of other jobs are triggered by them, not by their own cron.
  const flowList = [...flows];
  for (const [, jobId] of jobIds) {
    const parentJobs = flowList.filter((f) => f.endsWith(`-> ${jobId}`)).map((f) => f.split(" -> ")[0]).flatMap((ds) => flowList.filter((f) => f.endsWith(`-> ${ds}`)).map((f) => f.split(" -> ")[0])).filter((x) => [...jobIds.values()].includes(x));
    if (parentJobs.length) {
      const p = { ...(components[jobId].params ?? {}) } as Record<string, unknown>;
      delete p.schedule;
      components[jobId] = { ...components[jobId], params: p as never };
    }
  }
  const spec: ArchitectureSpec = { version: 1, name: "openlineage-import", description: `Imported from ${events.length} OpenLineage events.`, components, flows: flowList as FlowSpec[] };
  return { spec, warnings, unmapped: [], summary: `${jobIds.size} jobs, ${dsIds.size} datasets, ${runs.size} runs.` };
}
