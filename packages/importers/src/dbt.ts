import type { ArchitectureSpec, ComponentSpec, FlowSpec, SloSpec } from "@preflight/core";

interface DbtNode {
  unique_id: string;
  resource_type: string;
  name: string;
  description?: string;
  config?: { materialized?: string; tags?: string[]; meta?: Record<string, unknown> };
  depends_on?: { nodes?: string[] };
  meta?: Record<string, unknown>;
}

interface DbtSource extends DbtNode {
  source_name: string;
  freshness?: { warn_after?: { count?: number | null; period?: string | null }; error_after?: { count?: number | null; period?: string | null } } | null;
}

interface DbtExposure extends DbtNode {
  type?: string;
  label?: string;
  owner?: { name?: string; email?: string };
}

export interface DbtManifest {
  metadata?: { dbt_version?: string; adapter_type?: string; project_name?: string };
  nodes: Record<string, DbtNode>;
  sources?: Record<string, DbtSource>;
  exposures?: Record<string, DbtExposure>;
}

export interface DbtRunResults {
  results: Array<{ unique_id: string; status: string; execution_time: number; adapter_response?: { rows_affected?: number; bytes_processed?: number } }>;
}

export interface DbtImportOptions {
  /** Warehouse size the run_results durations were measured on. */
  warehouseSize?: string;
  /** Schedule for root models (default "0 2 * * *"). */
  schedule?: string;
  orchestrator?: "airflow" | "dagster" | "none";
  /** Assumed rows/day landing in each dbt source group (refine after import). */
  rowsPerDay?: number;
  /** Deadline for the final models, e.g. "06:00". */
  deadline?: string;
}

export interface ImportResult {
  spec: ArchitectureSpec;
  warnings: string[];
  unmapped: string[];
  summary: string;
}

const WAREHOUSE_BY_ADAPTER: Record<string, string> = {
  snowflake: "warehouse.snowflake",
  bigquery: "warehouse.bigquery",
  databricks: "warehouse.databricks_sql",
  spark: "warehouse.databricks_sql",
};

const PERIOD_SECONDS: Record<string, number> = { minute: 60, hour: 3600, day: 86400 };

export function safeId(s: string): string {
  const id = s.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  return /^[A-Za-z]/.test(id) ? id : `m_${id}`;
}

/** Builds a simulatable twin from dbt artifacts: models become batch jobs, durations come from run_results. */
export function importDbt(manifest: DbtManifest, runResults?: DbtRunResults, opts: DbtImportOptions = {}): ImportResult {
  const warnings: string[] = [];
  const unmapped: string[] = [];
  const adapter = manifest.metadata?.adapter_type ?? "snowflake";
  const whType = WAREHOUSE_BY_ADAPTER[adapter];
  if (!whType) warnings.push(`Adapter "${adapter}" has no warehouse model; using Snowflake as an approximation.`);
  const project = manifest.metadata?.project_name ?? "dbt-project";
  const size = opts.warehouseSize ?? "M";
  const components: Record<string, ComponentSpec> = {};
  const flows: FlowSpec[] = [];
  const slos: Record<string, SloSpec> = {};
  const idOf = new Map<string, string>();
  const used = new Set<string>();
  const claim = (base: string) => {
    let id = safeId(base);
    for (let i = 2; used.has(id); i++) id = `${safeId(base)}_${i}`;
    used.add(id);
    return id;
  };

  components.warehouse = { type: whType ?? "warehouse.snowflake", label: `${adapter} warehouse`, params: whType === "warehouse.bigquery" ? {} : { size } };
  used.add("warehouse");
  const orch = opts.orchestrator ?? "airflow";
  if (orch !== "none") {
    components.orchestrator = { type: orch === "dagster" ? "orchestrator.dagster" : "orchestrator.airflow", label: orch };
    used.add("orchestrator");
  }
  const timings = new Map((runResults?.results ?? []).map((r) => [r.unique_id, r]));

  // Sources: one assumed loader per source group feeding raw tables.
  const groups = new Map<string, string>();
  for (const s of Object.values(manifest.sources ?? {})) {
    if (!groups.has(s.source_name)) {
      const gid = claim(`${s.source_name}_loads`);
      groups.set(s.source_name, gid);
      components[gid] = {
        type: "source.events",
        label: `${s.source_name} loads`,
        params: { rate: `${((opts.rowsPerDay ?? 1_000_000) / 86400).toFixed(2)}/s`, profile: "constant", recordSize: "500B" },
        notes: "Assumed volume from the import: set the real row rate or replace with the actual EL tool (ingest.elt).",
      };
    }
    const id = claim(`${s.source_name}_${s.name}`);
    idOf.set(s.unique_id, id);
    components[id] = { type: "storage.warehouse_table", label: `${s.source_name}.${s.name}`, params: { platform: adapter === "bigquery" ? "bigquery" : adapter === "databricks" ? "databricks" : "snowflake" } };
    flows.push(`${groups.get(s.source_name)} -> ${id}`);
    const err = s.freshness?.error_after;
    if (err?.count && err.period && PERIOD_SECONDS[err.period]) {
      slos[claim(`${id}_fresh`)] = { type: "freshness", target: id, max: `${err.count * PERIOD_SECONDS[err.period]}s`, description: `dbt source freshness error_after ${err.count} ${err.period}(s)` };
    }
  }

  const models = Object.values(manifest.nodes).filter((n) => n.resource_type === "model" || n.resource_type === "snapshot" || n.resource_type === "seed");
  for (const n of Object.values(manifest.nodes)) if (!["model", "snapshot", "seed", "test", "analysis", "operation", "sql_operation", "unit_test"].includes(n.resource_type)) unmapped.push(n.unique_id);
  for (const m of models) idOf.set(m.unique_id, claim(m.name));

  for (const m of models) {
    const id = idOf.get(m.unique_id)!;
    const t = timings.get(m.unique_id);
    const mat = m.resource_type === "snapshot" ? "incremental" : m.resource_type === "seed" ? "table" : (m.config?.materialized ?? "view");
    const materialization = ["table", "incremental", "view", "ephemeral"].includes(mat) ? mat : "table";
    if (!["table", "incremental", "view", "ephemeral"].includes(mat)) warnings.push(`${m.name}: materialization "${mat}" approximated as table`);
    const parents = (m.depends_on?.nodes ?? []).filter((d) => idOf.has(d));
    const modelParents = parents.filter((d) => d.startsWith("model.") || d.startsWith("snapshot.") || d.startsWith("seed."));
    const params: Record<string, string | number> = { warehouse: "warehouse", materialization };
    if (orch !== "none") params.orchestrator = "orchestrator";
    if (t && t.execution_time > 0 && materialization !== "view" && materialization !== "ephemeral") {
      params.baseDuration = `${t.execution_time.toFixed(1)}s`;
      params.observedOn = size;
    }
    if (t?.adapter_response?.bytes_processed) params.tableSize = `${Math.max(1, Math.round(t.adapter_response.bytes_processed / 1e6))}MB`;
    if (modelParents.length === 0) params.schedule = opts.schedule ?? "0 2 * * *";
    if (t && t.status !== "success") warnings.push(`${m.name}: last run status "${t.status}"`);
    components[id] = { type: "batch.dbt_model", label: m.name, params, notes: m.description || undefined };
    for (const p of parents) flows.push(`${idOf.get(p)} -> ${id}`);
  }

  for (const e of Object.values(manifest.exposures ?? {})) {
    const id = claim(`exposure_${e.name}`);
    const dashboard = (e.type ?? "dashboard") === "dashboard";
    components[id] = dashboard
      ? { type: "serving.bi_dashboard", label: e.label ?? e.name, params: { warehouse: "warehouse", users: 50 } }
      : { type: "serving.app", label: e.label ?? e.name };
    for (const d of e.depends_on?.nodes ?? []) if (idOf.has(d)) flows.push(`${idOf.get(d)} -> ${id}`);
    const sla = (e.meta?.freshness_sla ?? e.config?.meta?.freshness_sla) as string | undefined;
    if (sla) slos[claim(`${id}_fresh`)] = { type: "freshness", target: id, max: sla, description: `exposure ${e.name} freshness` };
  }
  if (opts.deadline) {
    const leaves = models.filter((m) => !models.some((o) => (o.depends_on?.nodes ?? []).includes(m.unique_id)) && (m.config?.materialized ?? "view") !== "view");
    for (const l of leaves.slice(0, 5)) slos[claim(`${idOf.get(l.unique_id)}_deadline`)] = { type: "deadline", target: idOf.get(l.unique_id)!, by: opts.deadline };
  }
  const timed = models.filter((m) => timings.has(m.unique_id)).length;
  if (models.length && timed === 0) warnings.push("No run_results.json timings: durations are estimated from table sizes (pass --run-results to calibrate).");
  const spec: ArchitectureSpec = {
    version: 1,
    name: safeId(project).replace(/_/g, "-"),
    description: `Imported from dbt ${manifest.metadata?.dbt_version ?? ""} (${models.length} models, ${groups.size} source groups, adapter ${adapter}).`,
    components,
    flows,
    slos,
  };
  return {
    spec,
    warnings,
    unmapped,
    summary: `${models.length} models (${timed} with measured durations), ${Object.keys(manifest.sources ?? {}).length} source tables, ${Object.keys(manifest.exposures ?? {}).length} exposures, ${Object.keys(slos).length} SLOs.`,
  };
}
