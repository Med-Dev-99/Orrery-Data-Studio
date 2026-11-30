import { stringify } from "yaml";
import { formatDuration, formatTimeOfDay, parseSchedule, type ResolvedComponent } from "@preflight/core";
import { header, num, str, upstreamOf, type GenContext } from "../sizing";

const BATCH_KINDS = new Set(["batch"]);

function batchJobs(ctx: GenContext): ResolvedComponent[] {
  return ctx.topo.order.map((id) => ctx.arch.byId.get(id)!).filter((c) => BATCH_KINDS.has(c.type.kind));
}

/** Nearest upstream batch jobs (through tables/streams), i.e. task dependencies. */
function batchParents(ctx: GenContext, id: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const stack = upstreamOf(ctx, id).map((c) => c.id);
  while (stack.length) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    const c = ctx.arch.byId.get(n)!;
    if (c.type.kind === "batch") out.add(n);
    else if (c.type.kind !== "source") stack.push(...upstreamOf(ctx, n).map((u) => u.id));
  }
  return [...out];
}

function cronOf(c: ResolvedComponent): string | undefined {
  const s = str(c.params, "schedule", "");
  if (s) return s;
  const every = num(c.params, "syncEvery", 0);
  if (every > 0) return every % 3600 === 0 ? (every === 3600 ? "@hourly" : `0 */${every / 3600} * * *`) : `*/${Math.max(1, Math.round(every / 60))} * * * *`;
  return undefined;
}

export function dbt(ctx: GenContext): Record<string, string> {
  const models = ctx.arch.components.filter((c) => c.typeId === "batch.dbt_model");
  if (!models.length) return {};
  const out: Record<string, string> = {};
  const modelIds = new Set(models.map((m) => m.id));
  const sources = new Map<string, ResolvedComponent>();
  for (const m of models) {
    const refs: string[] = [];
    const srcs: string[] = [];
    for (const up of upstreamOf(ctx, m.id)) {
      if (modelIds.has(up.id)) refs.push(up.id);
      else {
        // Tables written by other jobs: reference the model that writes them, else declare a source.
        const writers = upstreamOf(ctx, up.id).filter((w) => modelIds.has(w.id));
        if (writers.length) refs.push(...writers.map((w) => w.id));
        else {
          sources.set(up.id, up);
          srcs.push(up.id);
        }
      }
    }
    const mat = str(m.params, "materialization", "table");
    const layer = m.id.startsWith("stg_") ? "staging" : m.id.startsWith("int_") ? "intermediate" : "marts";
    const cfg = mat === "incremental" ? `{{ config(materialized='incremental', unique_key='id', on_schema_change='append_new_columns') }}` : `{{ config(materialized='${mat}') }}`;
    const froms = [...new Set(refs)].map((r) => `{{ ref('${r}') }}`).concat(srcs.map((s) => `{{ source('raw', '${s}') }}`));
    const body = [
      cfg,
      `-- ${m.label}: ${mat}. Preflight estimate: ${describeBatch(ctx, m)}`,
      "",
      froms.length > 1 ? froms.map((f, i) => `${i === 0 ? "with" : ","} input_${i + 1} as (select * from ${f})`).join("\n") + "\n" : "",
      `select *`,
      `from ${froms.length > 1 ? "input_1" : (froms[0] ?? "/* TODO: input */")}`,
      mat === "incremental" ? "{% if is_incremental() %}\nwhere updated_at > (select max(updated_at) from {{ this }})\n{% endif %}" : "",
      "",
    ].join("\n");
    out[`dbt/models/${layer}/${m.id}.sql`] = body;
  }
  const freshness = ctx.arch.slos.filter((s) => s.type === "freshness");
  const srcYaml = {
    version: 2,
    sources: [
      {
        name: "raw",
        tables: [...sources.values()].map((s) => ({
          name: s.id,
          description: s.label,
          loaded_at_field: "_loaded_at",
          freshness: freshness.length ? { warn_after: { count: Math.max(1, Math.round((Math.min(...freshness.map((f) => f.threshold)) * 0.5) / 3600)), period: "hour" }, error_after: { count: Math.max(1, Math.round(Math.min(...freshness.map((f) => f.threshold)) / 3600)), period: "hour" } } : undefined,
        })),
      },
    ],
  };
  const exposures = ctx.arch.components.filter((c) => c.type.family === "serving" && batchParents(ctx, c.id).some((p) => modelIds.has(p)));
  out["dbt/models/sources.yml"] = stringify(srcYaml);
  out["dbt/models/schema.yml"] = stringify({
    version: 2,
    models: models.map((m) => ({ name: m.id, description: m.label, columns: [{ name: "id", tests: ["not_null", "unique"] }] })),
  });
  if (exposures.length) {
    out["dbt/models/exposures.yml"] = stringify({
      version: 2,
      exposures: exposures.map((e) => ({ name: e.id, label: e.label, type: e.typeId === "serving.bi_dashboard" ? "dashboard" : "application", owner: { name: ctx.arch.spec.owner ?? "data-team" }, depends_on: batchParents(ctx, e.id).filter((p) => modelIds.has(p)).map((p) => `ref('${p}')`) })),
    });
  }
  out["dbt/dbt_project.yml"] = stringify({
    name: ctx.prefix.replace(/-/g, "_"),
    version: "1.0.0",
    profile: ctx.prefix.replace(/-/g, "_"),
    "model-paths": ["models"],
    models: { [ctx.prefix.replace(/-/g, "_")]: { staging: { "+materialized": "view" }, marts: { "+materialized": "table" } } },
  });
  return out;
}

function describeBatch(ctx: GenContext, c: ResolvedComponent): string {
  const b = ctx.peak.batch.find((x) => x.id === c.id);
  if (!b) return "n/a";
  return `~${formatDuration(b.duration)} per run on ${(b.inputBytes / 1e9).toFixed(1)} GB, starts ${formatTimeOfDay(b.start % 86400)}`;
}

function taskCommand(c: ResolvedComponent): string {
  switch (c.typeId) {
    case "batch.dbt_model":
      return `dbt build --select ${c.id}`;
    case "batch.spark":
      return `spark-submit --name ${c.id} jobs/${c.id}.py`;
    case "batch.python":
      return `python jobs/${c.id}.py`;
    case "ingest.elt":
      return `echo "trigger connector sync for ${c.id} (Fivetran/Airbyte API)"`;
    default:
      return `echo "${c.id}"`;
  }
}

export function airflow(ctx: GenContext): Record<string, string> {
  const jobs = batchJobs(ctx);
  if (!jobs.length) return {};
  const roots = jobs.filter((j) => cronOf(j));
  const schedule = roots.length ? cronOf(roots.find((r) => str(r.params, "schedule", "")) ?? roots[0])! : "@daily";
  const orch = ctx.arch.components.find((c) => c.typeId === "orchestrator.airflow");
  const deadlines = ctx.arch.slos.filter((s) => s.type === "deadline");
  const ident = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");
  const lines = [
    header(ctx, "Airflow DAG", "#"),
    "import pendulum",
    "from airflow import DAG",
    "try:  # Airflow 3",
    "    from airflow.providers.standard.operators.bash import BashOperator",
    "except ImportError:  # Airflow 2",
    "    from airflow.operators.bash import BashOperator",
    "",
    "with DAG(",
    `    dag_id="${ident(ctx.arch.name)}",`,
    `    schedule="${schedule}",`,
    '    start_date=pendulum.datetime(2026, 1, 1, tz="UTC"),',
    "    catchup=False,",
    orch ? `    max_active_tasks=${Math.max(1, num(orch.params, "slots", 16))},` : "",
    `    tags=["preflight"],`,
    `    doc_md="""Generated by Preflight. ${deadlines.map((d) => `Deadline: ${d.target} by ${formatTimeOfDay(d.threshold)} UTC.`).join(" ")}""",`,
    ") as dag:",
    ...jobs.map((j) => `    ${ident(j.id)} = BashOperator(task_id="${j.id}", bash_command="${taskCommand(j)}", retries=${num(j.params, "retries", 1)}, retry_delay=pendulum.duration(seconds=${Math.round(num(j.params, "retryDelay", 300))}))`),
    "",
    ...jobs.flatMap((j) => batchParents(ctx, j.id).map((p) => `    ${ident(p)} >> ${ident(j.id)}`)),
    "",
  ].filter((l) => l !== "");
  const other = roots.filter((r) => cronOf(r) !== schedule);
  if (other.length) lines.push(`# Note: ${other.map((o) => `${o.id} runs on "${cronOf(o)}"`).join(", ")} — split into separate DAGs or sensors if needed.`);
  return { [`airflow/dags/${ident(ctx.arch.name)}.py`]: lines.join("\n") + "\n" };
}

export function dagster(ctx: GenContext): Record<string, string> {
  const jobs = batchJobs(ctx);
  if (!jobs.length) return {};
  const ident = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");
  const roots = jobs.filter((j) => cronOf(j));
  const lines = [
    header(ctx, "Dagster definitions", "#"),
    "import subprocess",
    "import dagster as dg",
    "",
    ...jobs.flatMap((j) => {
      const deps = batchParents(ctx, j.id);
      return [
        `@dg.asset(${deps.length ? `deps=[${deps.map(ident).join(", ")}], ` : ""}group_name="${ident(ctx.arch.name)}")`,
        `def ${ident(j.id)}() -> None:`,
        `    """${j.label} (${j.type.title})."""`,
        `    subprocess.run(${JSON.stringify(taskCommand(j))}, shell=True, check=True)`,
        "",
      ];
    }),
    "defs = dg.Definitions(",
    `    assets=[${jobs.map((j) => ident(j.id)).join(", ")}],`,
    "    schedules=[",
    ...roots.map((r) => {
      const sch = parseSchedule(cronOf(r));
      return `        dg.ScheduleDefinition(name="${ident(r.id)}_schedule", cron_schedule="${toCron(cronOf(r)!)}", target=dg.AssetSelection.assets(${ident(r.id)}).downstream()),${sch ? ` # every ${formatDuration(sch.every)}` : ""}`;
    }),
    "    ],",
    ")",
    "",
  ];
  return { [`dagster/${ident(ctx.arch.name)}_defs.py`]: lines.join("\n") };
}

function toCron(s: string): string {
  if (s === "@hourly") return "0 * * * *";
  if (s === "@daily") return "0 0 * * *";
  const every = /^every\s+(\S+)/.exec(s);
  if (every) {
    const sch = parseSchedule(s)!;
    return sch.every >= 3600 ? `0 */${Math.round(sch.every / 3600)} * * *` : `*/${Math.round(sch.every / 60)} * * * *`;
  }
  return s;
}
