/**
 * Everything the landing page states about the product, computed from the real catalog and engine. The result is
 * written to facts.json by `npm run landing:facts`; apps/web/test/landing-facts.test.ts fails when it goes stale.
 */
import {
  analyze,
  applyPatches,
  blastRadius,
  diffArchitectures,
  effectiveTraffic,
  trafficMultiplier,
  formatDuration,
  formatMoney,
  formatPct,
  HOST_PLANS,
  listComponentTypes,
  getPreset,
  getComponentType,
  listPresets,
  parseArchitectureYaml,
  resolveArchitecture,
  simulate,
  type ResolvedArchitecture,
} from "@preflight/core";
import { TARGETS } from "@preflight/codegen";
import { previewShape, type PreviewShape } from "../studio/previewShape";
import { TEMPLATE_META, TEMPLATE_ORDER } from "../templateMeta";
import { BRAND_ICONS } from "../brandIcons";

/** SVG marks and avatar images go to the landing; glyphs (not brands) fall back to the monogram. */
function logoOf(id: string): Logo | undefined {
  const i = BRAND_ICONS[id];
  if (!i) return undefined;
  if ("body" in i) return { viewBox: i.viewBox, body: i.body, ...(i.hex ? { hex: i.hex } : {}) };
  if ("image" in i) return { image: i.image };
  return undefined;
}
type Logo = { viewBox: string; body: string; hex?: string } | { image: string };

export interface ScenarioFacts {
  name: string;
  title: string;
  cost: string;
  busiest: string;
  busiestRho: number;
  bottleneck: string;
  goalsPassed: number;
  goalsTotal: number;
  goals: Array<{ name: string; label: string; pass: boolean; detail: string }>;
  /** Peak load per hero component. */
  load: Record<string, number>;
}

/** One seeded, minute-by-minute simulator run of a scenario. */
export interface SimFacts {
  name: string;
  title: string;
  cost: string;
  busiest: string;
  busiestRho: number;
  bottleneck: string;
  goalsPassed: number;
  goalsTotal: number;
  goals: Array<{ name: string; label: string; pass: boolean; detail: string }>;
  /** Peak offered load per hero component (momentary, can exceed 100%). */
  load: Record<string, number>;
  /** Worst lag per hero component, formatted. */
  lag: Record<string, string>;
  worstLag: string;
  decisionP99: string;
  lost: string;
  produced: string;
  featuresReady: string;
}

export interface LandingFacts {
  catalog: { products: number; models: number; serverPlans: number; providers: number; exportTargets: number; templates: number };
  fraud: {
    nodes: Array<{ id: string; label: string; product: string; color: string; mark: string; logo?: Logo }>;
    flows: Array<[string, string]>;
    normal: ScenarioFacts;
    peak: ScenarioFacts;
    blast: string;
    /** The same two days flown minute by minute by the simulator. */
    sim: { normal: SimFacts; peak: SimFacts };
    /** Traffic multiplier of the app source over one day, every 15 minutes (97 points). */
    traffic: { normal: number[]; peak: number[]; spike: string };
  };
  ci: { change: string; regressions: number; baseCost: string; headCost: string; saving: string; baseBusiest: string; headBusiest: string; goal: string; baseGoal: string; headGoal: string; blocked: boolean };
  /** Products on the landing conveyor, in data-flow order, with the behaviour model each one maps to. */
  conveyor: Array<{ id: string; title: string; vendor: string; mark: string; color: string; model: string; logo?: Logo }>;
  templates: Array<{ id: string; title: string; tag: string; description: string; components: number; scenarios: number; shape?: PreviewShape }>;
  /** A real simulator run of the fraud template on Black Friday, 12:00 → 06:00 next day, one sample every 6 minutes. */
  recorder: {
    start: number;
    step: number;
    traffic: number[];
    load: Record<string, number[]>;
    lag: Record<string, number[]>;
    decision: number[];
    events: Array<{ t: number; severity: string; component: string; message: string }>;
    result: { lost: string; produced: string; decisionP99: string; caughtUp: string };
  };
  /** Every template flown through each of its scenarios: one seeded simulator run each, incidents included. */
  departures: Array<{ id: string; tag: string; title: string; rows: Array<{ scenario: string; passed: number; total: number; worstLag: string; status: "PASS" | "SLO MISS" | "DATA LOSS" }> }>;
}

const CONVEYOR = [
  "segment",
  "debezium",
  "fivetran",
  "aws.msk",
  "redpanda.cloud",
  "confluent.standard",
  "aws.kinesis",
  "gcp.pubsub",
  "aws.managed_flink",
  "materialize",
  "databricks.structured_streaming",
  "apache.iceberg",
  "aws.s3",
  "snowflake.standard",
  "gcp.bigquery",
  "clickhouse.cloud",
  "trino",
  "aws.rds_postgres",
  "redis.cloud",
  "pinecone",
  "dbt.core",
  "apache.airflow",
  "dagster.plus",
  "metabase",
  "hetzner.cloud_cx",
];

const HERO = ["mobile_app", "ingest_api", "payments", "fraud_scoring", "fraud_alerts", "lake_writer", "lakehouse"];

const GOAL_LABEL: Record<string, string> = {
  fraud_decision: "Fraud decision p99 < 2 s",
  features_ready: "ML features ready by 05:00",
  no_data_loss: "Zero events dropped",
  budget: "Within cost budget",
};

function scenario(arch: ResolvedArchitecture, name: string, title: string): ScenarioFacts {
  const peak = analyze(arch, { scenario: name, load: "peak" });
  const avg = analyze(arch, { scenario: name, load: "avg" });
  const cur = arch.settings.currency;
  return {
    name,
    title,
    cost: formatMoney(avg.monthlyCost, cur),
    busiest: formatPct(peak.maxRho),
    busiestRho: Math.round(peak.maxRho * 1000) / 1000,
    bottleneck: peak.bottleneck ? (arch.byId.get(peak.bottleneck.id)?.label ?? peak.bottleneck.id) : "",
    goalsPassed: peak.slos.filter((s) => s.pass).length,
    goalsTotal: peak.slos.length,
    goals: peak.slos.map((s) => ({ name: s.name, label: GOAL_LABEL[s.name] ?? s.name, pass: s.pass, detail: s.detail })),
    load: Object.fromEntries(HERO.map((id) => [id, Math.round((peak.byId.get(id)?.rho ?? 0) * 1000) / 1000])),
  };
}

const bigNumber = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`);

function simFacts(arch: ResolvedArchitecture, name: string, title: string): SimFacts {
  const sim = simulate(arch, { scenario: name });
  const nodes = sim.nodes.filter((x) => x.kind !== "source");
  const top = nodes.reduce((a, b) => (b.peakOfferedLoad > a.peakOfferedLoad ? b : a));
  const worst = nodes.reduce((a, b) => (b.maxLagSeconds > a.maxLagSeconds ? b : a));
  const byId = new Map(sim.nodes.map((x) => [x.id, x]));
  const decision = sim.slos.find((x) => x.name === "fraud_decision")!;
  const features = sim.slos.find((x) => x.name === "features_ready");
  return {
    name,
    title,
    cost: formatMoney(sim.monthlyCost, sim.currency),
    busiest: formatPct(top.peakOfferedLoad),
    busiestRho: Math.round(top.peakOfferedLoad * 1000) / 1000,
    bottleneck: top.label,
    goalsPassed: sim.slos.filter((x) => x.pass).length,
    goalsTotal: sim.slos.length,
    goals: sim.slos.map((x) => ({ name: x.name, label: GOAL_LABEL[x.name] ?? x.name, pass: x.pass, detail: x.detail })),
    load: Object.fromEntries(HERO.map((id) => [id, Math.round((byId.get(id)?.peakOfferedLoad ?? 0) * 1000) / 1000])),
    lag: Object.fromEntries(HERO.map((id) => [id, formatDuration(byId.get(id)?.maxLagSeconds ?? 0)])),
    worstLag: `${worst.label} ${formatDuration(worst.maxLagSeconds)}`,
    decisionP99: formatDuration(decision.value),
    lost: bigNumber(sim.lost.total),
    produced: bigNumber(sim.produced),
    featuresReady: features ? (/completion (\d\d:\d\d)/.exec(features.detail)?.[1] ?? "") : "",
  };
}

const sig = (v: number, d = 3) => (v === 0 || !Number.isFinite(v) ? 0 : Number(v.toPrecision(d)));

function recorder(arch: ResolvedArchitecture): LandingFacts["recorder"] {
  const sim = simulate(arch, { scenario: "black_friday" });
  const step = sim.series.t[1] - sim.series.t[0];
  const start = 12 * 3600;
  const end = 30 * 3600;
  const idx = sim.series.t.map((t, i) => [t, i] as const).filter(([t]) => t >= start && t <= end).map(([, i]) => i);
  const pick = (arr: number[]) => idx.map((i) => sig(arr[i]));
  const fmtClock = (t: number) => `${String(Math.floor(t / 3600) % 24).padStart(2, "0")}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}`;
  const recovered = sim.events.find((e) => e.component === "fraud_scoring" && /recovered/.test(e.message));
  const decision = sim.slos.find((x) => x.name === "fraud_decision")!;
  return {
    start: sim.series.t[idx[0]],
    step,
    traffic: pick(sim.series.nodes.mobile_app.outRate),
    load: Object.fromEntries(HERO.map((id) => [id, pick(sim.series.nodes[id].utilization)])),
    lag: Object.fromEntries(HERO.map((id) => [id, pick(sim.series.nodes[id].lag)])),
    decision: pick(sim.series.slo.fraud_decision ?? []),
    events: sim.events.filter((e) => e.t >= start && e.t <= end).map((e) => ({ t: e.t, severity: e.severity, component: e.component ?? "", message: e.message })),
    result: { lost: bigNumber(sim.lost.total), produced: bigNumber(sim.produced), decisionP99: formatDuration(decision.value), caughtUp: recovered ? fmtClock(recovered.t) : "" },
  };
}

function departures(examples: Record<string, string>): LandingFacts["departures"] {
  return TEMPLATE_ORDER.filter((id) => examples[id]).map((id) => {
    const arch = parseArchitectureYaml(examples[id]).arch!;
    const rows = [...arch.scenarios.keys()]
      .filter((k) => k !== "growth")
      .map((name) => {
        const sim = simulate(arch, { scenario: name });
        const passed = sim.slos.filter((x) => x.pass).length;
        const worst = Math.max(0, ...sim.nodes.filter((x) => x.kind !== "source").map((x) => x.maxLagSeconds));
        // DATA LOSS: records were lost. SLO MISS: SLOs missed, nothing lost. PASS: every SLO met.
        const status: "PASS" | "SLO MISS" | "DATA LOSS" = passed === sim.slos.length ? "PASS" : sim.lost.total > 0 ? "DATA LOSS" : "SLO MISS";
        return { scenario: name.replace(/_/g, " ").toUpperCase(), passed, total: sim.slos.length, worstLag: formatDuration(worst), status };
      });
    return { id, tag: TEMPLATE_META[id]?.tag ?? "Example", title: TEMPLATE_META[id]?.title ?? id, rows };
  });
}

function dayCurve(arch: ResolvedArchitecture, scenario: string): number[] {
  const tr = effectiveTraffic(arch.byId.get("mobile_app")!, arch.scenarios.get(scenario)!);
  return Array.from({ length: 97 }, (_, i) => Math.round(trafficMultiplier(tr, i * 900, 86400) * 1000) / 1000);
}

/** @param examples example id → YAML text (the files in /examples). */
export function computeFacts(examples: Record<string, string>): LandingFacts {
  const fraudSpec = parseArchitectureYaml(examples["realtime-fraud"]).spec!;
  const fraud = resolveArchitecture(fraudSpec).arch!;
  const nodes = HERO.map((id) => {
    const c = fraud.byId.get(id)!;
    return { id, label: c.label, product: c.preset?.title ?? c.type.title, color: c.preset?.color ?? "#888888", mark: c.preset?.mark ?? c.type.title.slice(0, 2), logo: c.preset ? logoOf(c.preset.id) : undefined };
  });
  const flows = fraud.flows.filter((f) => HERO.includes(f.from) && HERO.includes(f.to)).map((f) => [f.from, f.to] as [string, string]);

  // CI story: a cost-cutting pull request shrinks fraud scoring from 16 to 10 workers.
  const headSpec = applyPatches(fraudSpec, [{ op: "setParam", component: "fraud_scoring", param: "parallelism", value: 10 }]);
  const head = resolveArchitecture(headSpec).arch!;
  const d = diffArchitectures(fraud, head, { scenarios: ["baseline"], runs: 0 });
  const sc = d.scenarios[0];
  const cur = fraud.settings.currency;
  const goalBase = sc.base.slos.find((s) => s.name === "fraud_decision")!;
  const goalHead = sc.head.slos.find((s) => s.name === "fraud_decision")!;
  const fmtGoal = (s: typeof goalBase) => (s.pass ? `${formatDuration(s.value)} ✓` : Number.isFinite(s.value) ? `${formatDuration(s.value)} ✗` : "can't keep up ✗");

  const templates = TEMPLATE_ORDER.filter((id) => examples[id]).map((id) => {
    const spec = parseArchitectureYaml(examples[id]).spec!;
    return {
      id,
      title: TEMPLATE_META[id]?.title ?? id,
      tag: TEMPLATE_META[id]?.tag ?? "Example",
      description: spec.description ?? "",
      components: Object.keys(spec.components).length,
      scenarios: new Set(["baseline", ...Object.keys(spec.scenarios ?? {})].filter((k) => k !== "growth")).size,
      shape: previewShape(spec),
    };
  });

  return {
    catalog: {
      products: listPresets().length,
      models: listComponentTypes().length,
      serverPlans: HOST_PLANS.length,
      providers: new Set(HOST_PLANS.filter((p) => p.provider !== "Own hardware").map((p) => p.provider)).size,
      exportTargets: TARGETS.length,
      templates: templates.length,
    },
    fraud: {
      nodes,
      flows,
      normal: scenario(fraud, "baseline", "Normal day"),
      peak: scenario(fraud, "black_friday", "Black Friday"),
      blast: blastRadius(fraud, "payments", 3600).summary,
      sim: { normal: simFacts(fraud, "baseline", "Normal day"), peak: simFacts(fraud, "black_friday", "Black Friday") },
      traffic: {
        normal: dayCurve(fraud, "baseline"),
        peak: dayCurve(fraud, "black_friday"),
        spike: (() => {
          const sp = fraudSpec.scenarios?.black_friday?.traffic?.spikes?.[0];
          return sp ? `${sp.at} ×${sp.factor} for ${sp.duration}` : "";
        })(),
      },
    },
    ci: {
      change: "fraud_scoring.parallelism: 16 → 10",
      regressions: d.regressions.length,
      baseCost: formatMoney(sc.base.monthlyCost, cur),
      headCost: formatMoney(sc.head.monthlyCost, cur),
      saving: formatMoney(sc.base.monthlyCost - sc.head.monthlyCost, cur),
      baseBusiest: formatPct(sc.base.maxRho),
      headBusiest: formatPct(sc.head.maxRho),
      goal: "Fraud decision p99 ≤ 2 s",
      baseGoal: fmtGoal(goalBase),
      headGoal: fmtGoal(goalHead),
      blocked: d.failed,
    },
    conveyor: CONVEYOR.map((id) => {
      const p = getPreset(id);
      if (!p) throw new Error(`landing conveyor: unknown product ${id}`);
      return { id, title: p.title, vendor: p.vendor, mark: p.mark, color: p.color, model: getComponentType(p.type)!.title, logo: logoOf(id) };
    }),
    templates,
    recorder: recorder(fraud),
    departures: departures(examples),
  };
}
