import type { ArchitectureSpec, ResolvedArchitecture } from "../spec/types";
import { monteCarlo } from "../engine/montecarlo";
import { formatDuration, formatMoney, formatPct, formatTimeOfDay } from "../units";
import { analyze } from "./analytic";
import { review, type Finding } from "./review";

export interface ScenarioSummary {
  monthlyCost: number;
  costRange?: [number, number];
  maxRho: number;
  bottleneck?: string;
  slos: Array<{ name: string; type: string; pass: boolean; passRate?: number; value: number; threshold: number; unit: string }>;
  lossProbability?: number;
}

export interface ArchitectureDiff {
  base: string;
  head: string;
  structural: {
    added: string[];
    removed: string[];
    params: Array<{ component: string; param: string; from: unknown; to: unknown }>;
    flowsAdded: string[];
    flowsRemoved: string[];
  };
  scenarios: Array<{ name: string; base: ScenarioSummary; head: ScenarioSummary }>;
  newFindings: Finding[];
  resolvedFindings: Finding[];
  regressions: string[];
  improvements: string[];
  failed: boolean;
  markdown: string;
}

export interface DiffOptions {
  scenarios?: string[];
  /** Monte Carlo runs per scenario (0 = analytic only, fastest). */
  runs?: number;
  /** Fail when monthly cost grows more than this ratio (e.g. 0.2 = +20%). */
  maxCostIncrease?: number;
}

function summarize(arch: ResolvedArchitecture, scenario: string, runs: number): ScenarioSummary {
  const peak = analyze(arch, { scenario, load: "peak" });
  const avg = analyze(arch, { scenario, load: "avg" });
  const s: ScenarioSummary = {
    monthlyCost: avg.monthlyCost,
    maxRho: peak.maxRho,
    bottleneck: peak.bottleneck?.id,
    slos: peak.slos.map((x) => ({ name: x.name, type: x.type, pass: x.pass, value: x.value, threshold: x.threshold, unit: x.unit })),
  };
  if (runs > 0) {
    const mc = monteCarlo(arch, { scenario, runs });
    s.monthlyCost = mc.monthlyCost.p50;
    s.costRange = [mc.monthlyCost.p10, mc.monthlyCost.p90];
    s.lossProbability = mc.loss.probability;
    s.slos = mc.slos.map((x) => ({ name: x.name, type: x.type, pass: x.passRate >= 0.95, passRate: x.passRate, value: x.value.p90, threshold: x.threshold, unit: x.unit }));
  }
  return s;
}

function structural(base: ArchitectureSpec, head: ArchitectureSpec): ArchitectureDiff["structural"] {
  const bk = Object.keys(base.components);
  const hk = Object.keys(head.components);
  const params: ArchitectureDiff["structural"]["params"] = [];
  for (const id of hk) {
    const b = base.components[id];
    const h = head.components[id];
    if (!b) continue;
    if (b.type !== h.type) params.push({ component: id, param: "type", from: b.type, to: h.type });
    const keys = new Set([...Object.keys(b.params ?? {}), ...Object.keys(h.params ?? {})]);
    for (const k of keys) {
      const from = b.params?.[k];
      const to = h.params?.[k];
      if (JSON.stringify(from) !== JSON.stringify(to)) params.push({ component: id, param: k, from: from ?? "(default)", to: to ?? "(default)" });
    }
  }
  const flowKey = (f: unknown) => (typeof f === "string" ? f.replace(/\s+/g, " ").trim() : `${(f as { from: string }).from} -> ${(f as { to: string }).to}`);
  const bf = new Set((base.flows ?? []).map(flowKey));
  const hf = new Set((head.flows ?? []).map(flowKey));
  return {
    added: hk.filter((k) => !bk.includes(k)),
    removed: bk.filter((k) => !hk.includes(k)),
    params,
    flowsAdded: [...hf].filter((f) => !bf.has(f)),
    flowsRemoved: [...bf].filter((f) => !hf.has(f)),
  };
}

function fmtValue(v: number, unit: string, cur: string): string {
  if (!Number.isFinite(v)) return "∞";
  switch (unit) {
    case "seconds":
      return formatDuration(v);
    case "time":
      return formatTimeOfDay(v);
    case "money":
      return formatMoney(v, cur);
    case "ratio":
      return formatPct(v, 2);
    default:
      return String(Math.round(v));
  }
}

/** "terraform plan for behaviour": compares two versions of an architecture across scenarios. */
export function diffArchitectures(base: ResolvedArchitecture, head: ResolvedArchitecture, opts: DiffOptions = {}): ArchitectureDiff {
  const runs = opts.runs ?? 0;
  const names = opts.scenarios?.length ? opts.scenarios : [...head.scenarios.keys()].filter((n) => base.scenarios.has(n));
  const scenarios = names.map((name) => ({ name, base: summarize(base, name, runs), head: summarize(head, name, runs) }));
  const rb = review(base);
  const rh = review(head);
  const bIds = new Set(rb.findings.map((f) => f.id));
  const hIds = new Set(rh.findings.map((f) => f.id));
  const newFindings = rh.findings.filter((f) => !bIds.has(f.id) && f.severity !== "info");
  const resolvedFindings = rb.findings.filter((f) => !hIds.has(f.id) && f.severity !== "info");
  const regressions: string[] = [];
  const improvements: string[] = [];
  const cur = head.settings.currency;
  for (const s of scenarios) {
    for (const hs of s.head.slos) {
      const bs = s.base.slos.find((x) => x.name === hs.name);
      if (!bs) continue;
      if (bs.pass && !hs.pass) regressions.push(`[${s.name}] SLO ${hs.name} now fails (${fmtValue(hs.value, hs.unit, cur)} vs ${fmtValue(hs.threshold, hs.unit, cur)})`);
      if (!bs.pass && hs.pass) improvements.push(`[${s.name}] SLO ${hs.name} now passes`);
    }
    const dc = (s.head.monthlyCost - s.base.monthlyCost) / Math.max(1, s.base.monthlyCost);
    if (opts.maxCostIncrease !== undefined && dc > opts.maxCostIncrease) regressions.push(`[${s.name}] monthly cost +${formatPct(dc)} exceeds the allowed +${formatPct(opts.maxCostIncrease)}`);
    if (s.base.maxRho < 1 && s.head.maxRho >= 1) regressions.push(`[${s.name}] ${s.head.bottleneck} saturates at peak`);
    if (s.base.maxRho >= 1 && s.head.maxRho < 1) improvements.push(`[${s.name}] no longer saturated at peak`);
  }
  for (const f of newFindings) if (f.severity === "critical") regressions.push(`new critical finding: ${f.title}`);
  const st = structural(base.spec, head.spec);
  const failed = regressions.length > 0;
  const markdown = renderDiffMarkdown(base, head, st, scenarios, newFindings, resolvedFindings, regressions, improvements, failed, runs);
  return { base: base.name, head: head.name, structural: st, scenarios, newFindings, resolvedFindings, regressions, improvements, failed, markdown };
}

function renderDiffMarkdown(
  base: ResolvedArchitecture,
  head: ResolvedArchitecture,
  st: ArchitectureDiff["structural"],
  scenarios: ArchitectureDiff["scenarios"],
  newFindings: Finding[],
  resolved: Finding[],
  regressions: string[],
  improvements: string[],
  failed: boolean,
  runs: number,
): string {
  const cur = head.settings.currency;
  const L: string[] = [];
  L.push(`## ${failed ? "❌" : "✅"} Preflight architecture check: \`${head.name}\``);
  L.push("");
  L.push(failed ? `**${regressions.length} regression(s)** found against the base version.` : "No regressions against the base version.");
  L.push("");
  const changes = [
    ...st.added.map((a) => `➕ component \`${a}\` (${head.spec.components[a].type})`),
    ...st.removed.map((r) => `➖ component \`${r}\``),
    ...st.params.map((p) => `✏️ \`${p.component}.${p.param}\`: ${JSON.stringify(p.from)} → ${JSON.stringify(p.to)}`),
    ...st.flowsAdded.map((f) => `➕ flow \`${f}\``),
    ...st.flowsRemoved.map((f) => `➖ flow \`${f}\``),
  ];
  if (changes.length) {
    L.push("<details><summary>Changes</summary>", "", ...changes.map((c) => `- ${c}`), "", "</details>", "");
  }
  for (const s of scenarios) {
    L.push(`### Scenario \`${s.name}\`${runs > 0 ? ` (Monte Carlo, ${runs} runs)` : " (analytic, peak load)"}`);
    L.push("");
    L.push("| Metric | Base | Head | Δ |");
    L.push("|---|---|---|---|");
    const dc = s.head.monthlyCost - s.base.monthlyCost;
    const pct = s.base.monthlyCost > 0 ? dc / s.base.monthlyCost : 0;
    const range = (x: ScenarioSummary) => (x.costRange ? ` (${formatMoney(x.costRange[0], cur)}–${formatMoney(x.costRange[1], cur)})` : "");
    L.push(`| Monthly cost | ${formatMoney(s.base.monthlyCost, cur)}${range(s.base)} | ${formatMoney(s.head.monthlyCost, cur)}${range(s.head)} | ${dc >= 0 ? "+" : ""}${formatMoney(dc, cur)} (${pct >= 0 ? "+" : ""}${formatPct(pct)}) ${Math.abs(pct) > 0.1 ? (pct > 0 ? "⚠️" : "💰") : ""} |`);
    L.push(`| Peak utilisation | ${formatPct(s.base.maxRho)} (${s.base.bottleneck ?? "-"}) | ${formatPct(s.head.maxRho)} (${s.head.bottleneck ?? "-"}) | ${s.head.maxRho >= 1 ? "❌" : s.head.maxRho > s.base.maxRho + 0.05 ? "⚠️" : "✅"} |`);
    if (s.head.lossProbability !== undefined) L.push(`| P(data loss) | ${formatPct(s.base.lossProbability ?? 0)} | ${formatPct(s.head.lossProbability)} | ${s.head.lossProbability > (s.base.lossProbability ?? 0) ? "⚠️" : "✅"} |`);
    for (const hs of s.head.slos) {
      const bs = s.base.slos.find((x) => x.name === hs.name);
      const bv = bs ? `${fmtValue(bs.value, bs.unit, cur)}${bs.passRate !== undefined ? ` · ${formatPct(bs.passRate)} pass` : ""}` : "new";
      const hv = `${fmtValue(hs.value, hs.unit, cur)}${hs.passRate !== undefined ? ` · ${formatPct(hs.passRate)} pass` : ""}`;
      L.push(`| SLO \`${hs.name}\` (≤ ${fmtValue(hs.threshold, hs.unit, cur)}) | ${bv} | ${hv} | ${hs.pass ? (bs && !bs.pass ? "✅ fixed" : "✅") : "❌"} |`);
    }
    L.push("");
  }
  if (regressions.length) L.push("**Regressions**", "", ...regressions.map((r) => `- ❌ ${r}`), "");
  if (improvements.length) L.push("**Improvements**", "", ...improvements.map((r) => `- ✅ ${r}`), "");
  if (newFindings.length) L.push("**New findings**", "", ...newFindings.slice(0, 10).map((f) => `- **${f.severity}** ${f.title}: ${f.recommendation}`), "");
  if (resolved.length) L.push("**Resolved findings**", "", ...resolved.slice(0, 10).map((f) => `- ~~${f.title}~~`), "");
  L.push(`<sub>Generated by Preflight · base \`${base.name}\` vs head \`${head.name}\` · numbers are model estimates; calibrate with production telemetry to tighten them.</sub>`);
  return L.join("\n");
}
