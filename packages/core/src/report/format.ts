import type { AnalyticResult } from "../analysis/analytic";
import type { CompareResult } from "../analysis/compare";
import type { BlastRadius, RunwayResult, SensitivityResult } from "../analysis/impact";
import type { ReviewResult } from "../analysis/review";
import type { MonteCarloResult } from "../engine/montecarlo";
import type { SimResult, SloResult } from "../engine/types";
import type { OptimizeResult } from "../optimize/optimizer";
import type { HostingReport } from "../hosting/analysis";
import { GUARANTEE_LABELS, type Guarantee, type GuaranteeReport } from "../analysis/guarantees";
import type { LoadLadderResult, SloBudget } from "../analysis/capacity";
import type { CostAllocation } from "../analysis/finops";
import type { BackfillPlan } from "../analysis/backfill";
import { EXIT_PROVIDERS, type CloudExitResult, type MigrationPlan } from "../analysis/migration";
import { WRITE_LABELS } from "../catalog/delivery";
import { formatBytes, formatDuration, formatMoney, formatNumber, formatPct, formatSimClock, formatTimeOfDay } from "../units";

/** Markdown renderers shared by the CLI, the AI agent tools, the MCP server and CI comments. */

export function fmtSloValue(s: { value: number; unit: string }, currency: string): string {
  if (!Number.isFinite(s.value)) return "∞";
  switch (s.unit) {
    case "seconds":
      return formatDuration(s.value);
    case "time":
      return formatTimeOfDay(s.value);
    case "money":
      return formatMoney(s.value, currency);
    case "ratio":
      return formatPct(s.value, 2);
    default:
      return formatNumber(s.value);
  }
}

function sloTable(slos: SloResult[], currency: string): string[] {
  if (!slos.length) return ["_No SLOs defined._"];
  return ["| SLO | Result | Value | Target |", "|---|---|---|---|", ...slos.map((s) => `| ${s.name} | ${s.pass ? "✅ pass" : "❌ fail"} | ${fmtSloValue(s, currency)} | ${fmtSloValue({ value: s.threshold, unit: s.unit }, currency)} |`)];
}

export function formatAnalytic(a: AnalyticResult): string {
  const L = [`### Analytic estimate (${a.load} load, scenario \`${a.scenario}\`)`, "", `Monthly cost **${formatMoney(a.monthlyCost, a.currency)}** · peak utilisation **${formatPct(a.maxRho)}**${a.bottleneck ? ` (bottleneck: ${a.bottleneck.id}, ${a.bottleneck.limitedBy})` : ""}`, ""];
  L.push("| Component | In | Capacity | Utilisation | Latency p99 | Cost/month |", "|---|---|---|---|---|---|");
  for (const n of a.nodes) {
    if (n.kind === "pool") {
      L.push(`| ${n.id} | - | - | - | - | ${formatMoney(n.monthlyCost, a.currency)} |`);
      continue;
    }
    const util = n.kind === "source" ? "-" : `${n.saturated ? "🔴" : n.rho >= 0.8 ? "🟠" : "🟢"} ${formatPct(n.rho)}`;
    const cap = n.kind === "batch" ? n.limitedBy : Number.isFinite(n.mu) && n.mu < 1e11 ? `${formatNumber(n.mu)}/s` : "-";
    L.push(`| ${n.id} | ${formatNumber(n.lambdaIn)}/s | ${cap} | ${util} | ${n.kind === "source" ? "-" : formatDuration(n.latencyP99)} | ${formatMoney(n.monthlyCost, a.currency)} |`);
  }
  L.push("", ...sloTable(a.slos, a.currency));
  if (a.warnings.length) L.push("", ...a.warnings.map((w) => `> ⚠️ ${w}`));
  return L.join("\n");
}

export function formatSimulation(r: SimResult): string {
  const L = [
    `### Simulation: \`${r.architecture}\` / scenario \`${r.scenario}\``,
    "",
    `Horizon ${formatDuration(r.horizon)} at ${formatDuration(r.tick)} ticks (seed ${r.seed}, ${r.durationMs} ms). Monthly cost **${formatMoney(r.monthlyCost, r.currency)}**. Produced ${formatNumber(r.produced)} records, lost **${formatNumber(r.lost.total)}**.`,
    "",
    ...sloTable(r.slos, r.currency),
    "",
    "| Component | Peak load | Max lag | Lost | Health | Cost/month |",
    "|---|---|---|---|---|---|",
  ];
  for (const n of r.nodes) {
    const lost = n.dropped + n.lostToRetention + n.errorsLost + n.retryExhausted;
    const icon = { healthy: "🟢", idle: "⚪", warning: "🟠", saturated: "🔴", failed: "⛔" }[n.health];
    L.push(`| ${n.id} | ${formatPct(n.peakOfferedLoad)} | ${formatDuration(n.maxLagSeconds)} | ${formatNumber(lost)} | ${icon} ${n.health} | ${formatMoney(n.monthlyCost, r.currency)} |`);
  }
  const notable = r.events.filter((e) => e.severity !== "info").slice(0, 12);
  if (notable.length) L.push("", "**Timeline**", "", ...notable.map((e) => `- \`${formatSimClock(e.t)}\` ${e.severity === "critical" ? "🔴" : "🟠"} ${e.message}`));
  if (r.warnings.length) L.push("", ...r.warnings.map((w) => `> ${w}`));
  return L.join("\n");
}

export function formatMonteCarlo(m: MonteCarloResult): string {
  const c = m.currency;
  const L = [
    `### Monte Carlo: ${m.runs} runs, scenario \`${m.scenario}\``,
    "",
    `Monthly cost **${formatMoney(m.monthlyCost.p50, c)}** (80% range ${formatMoney(m.monthlyCost.p10, c)} – ${formatMoney(m.monthlyCost.p90, c)}) · P(data loss) **${formatPct(m.loss.probability)}** · ${m.uncertainParameters.length} uncertain parameter(s) sampled (${m.durationMs} ms)`,
    "",
    "| SLO | P(pass) | 95% CI | p50 | p90 | Target |",
    "|---|---|---|---|---|---|",
    ...m.slos.map((s) => `| ${s.name} | ${s.passRate >= 0.95 ? "✅" : s.passRate >= 0.8 ? "🟠" : "❌"} ${formatPct(s.passRate)} | ${formatPct(s.passCi[0])}–${formatPct(s.passCi[1])} | ${fmtSloValue({ value: s.value.p50, unit: s.unit }, c)} | ${fmtSloValue({ value: s.value.p90, unit: s.unit }, c)} | ${fmtSloValue({ value: s.threshold, unit: s.unit }, c)} |`),
  ];
  const risky = m.nodes.filter((n) => n.saturatedProbability > 0).sort((a, b) => b.saturatedProbability - a.saturatedProbability);
  if (risky.length) L.push("", "**Saturation risk**: " + risky.map((n) => `${n.id} ${formatPct(n.saturatedProbability)}`).join(", "));
  return L.join("\n");
}

export function formatReview(r: ReviewResult): string {
  const icon = { critical: "🔴", high: "🟠", medium: "🟡", low: "🔵", info: "⚪" };
  const L = [`### Design review: ${r.summary}`, ""];
  for (const f of r.findings) {
    L.push(`${icon[f.severity]} **${f.title}** _(${f.severity}, ${f.category})_`, `  ${f.detail}`, `  → ${f.recommendation}${f.fix ? ` _(auto-fix: ${f.fix.description})_` : ""}`, "");
  }
  if (!r.findings.length) L.push("No findings. 🎉");
  return L.join("\n");
}

export function formatBlast(b: BlastRadius, currency: string): string {
  return [
    `### Blast radius: \`${b.component}\` down for ${formatDuration(b.outage)}`,
    "",
    b.summary,
    "",
    b.affectedConsumers.length ? `**Consumers**: ${b.affectedConsumers.map((c) => `${c.label}${c.impact > 0 ? ` (${formatMoney(c.impact, currency)})` : ""}`).join(", ")}` : "",
    b.affectedSlos.length ? `**SLOs at risk**: ${b.affectedSlos.join(", ")}` : "",
    "",
    ...b.upstream.map((u) => `- ${u.label}: absorbs ${Number.isFinite(u.absorbsFor) ? formatDuration(u.absorbsFor) : "indefinitely"} → ${u.consequence}`),
  ]
    .filter((x) => x !== undefined)
    .join("\n");
}

export function formatRunway(r: RunwayResult, currency: string): string {
  const L = [`### Capacity runway`, "", r.summary, "", "| Month | Traffic | Peak utilisation | Bottleneck | Cost/month | Failing SLOs |", "|---|---|---|---|---|---|"];
  const step = Math.max(1, Math.floor(r.points.length / 13));
  for (let i = 0; i < r.points.length; i += step) {
    const p = r.points[i];
    L.push(`| ${p.month} | ×${p.multiplier.toFixed(2)} | ${p.maxRho >= 1 ? "🔴" : p.maxRho >= 0.8 ? "🟠" : "🟢"} ${formatPct(p.maxRho)} | ${p.bottleneck ?? "-"} | ${formatMoney(p.monthlyCost, currency)} | ${p.failingSlos.join(", ") || "-"} |`);
  }
  return L.join("\n");
}

export function formatSensitivity(s: SensitivityResult): string {
  const L = [`### Sensitivity of \`${s.metric}\` (base ${formatNumber(s.base)})`, "", s.summary, "", "| Input | p10 → p90 | Metric at p10 | Metric at p90 |", "|---|---|---|---|"];
  for (const i of s.items.slice(0, 12)) L.push(`| ${i.component}.${i.param} | ${formatNumber(i.low)} → ${formatNumber(i.high)} | ${formatNumber(i.metricLow)} | ${formatNumber(i.metricHigh)} |`);
  return L.join("\n");
}

export function formatCompare(c: CompareResult, currency: string): string {
  const L = [`### Comparison (scenario \`${c.scenario}\`)`, "", "| Design | Cost/month | Peak utilisation | SLOs | Score | Pareto |", "|---|---|---|---|---|---|"];
  for (const e of c.entries) {
    const slo = e.allSlosProbability !== undefined ? `${formatPct(e.allSlosProbability)} of days` : `${e.slosPassed}/${e.slosTotal}`;
    const cost = e.costRange ? `${formatMoney(e.monthlyCost, currency)} (${formatMoney(e.costRange[0], currency)}–${formatMoney(e.costRange[1], currency)})` : formatMoney(e.monthlyCost, currency);
    L.push(`| ${e.name}${e.name === c.recommended ? " ⭐" : ""} | ${cost} | ${formatPct(e.maxRho)} | ${slo} | ${e.score} | ${c.pareto.includes(e.name) ? "●" : ""} |`);
  }
  L.push("", `**Recommendation**: ${c.rationale}`);
  return L.join("\n");
}

export function formatOptimize(o: OptimizeResult, currency: string): string {
  const L = [
    `### Optimizer: ${o.feasible ? "✅ feasible" : "❌ infeasible"} (${o.evaluations} designs evaluated)`,
    "",
    `Cost ${formatMoney(o.before.cost, currency)} → **${formatMoney(o.after.cost, currency)}**/month (${o.before.cost > 0 ? `${o.after.cost <= o.before.cost ? "" : "+"}${formatPct(o.after.cost / o.before.cost - 1)}` : ""}) · peak utilisation ${formatPct(o.before.maxRho)} → ${formatPct(o.after.maxRho)}`,
    "",
  ];
  if (o.changes.length) L.push("| Component | Parameter | From | To |", "|---|---|---|---|", ...o.changes.map((c) => `| ${c.component} | ${c.param} | ${JSON.stringify(c.from)} | ${JSON.stringify(c.to)} |`));
  else L.push("_No parameter changes._");
  if (o.before.failing.length) L.push("", `Before: ${o.before.failing.join(", ")}`);
  if (o.after.failing.length) L.push(`After: ${o.after.failing.join(", ")}`);
  if (o.verification) L.push("", `Monte Carlo verification (${o.verification.runs} runs): ${Object.entries(o.verification.sloPassRates).map(([k, v]) => `${k} ${formatPct(v)}`).join(", ") || "no SLOs"}; cost p50 ${formatMoney(o.verification.monthlyCostP50, currency)}, p90 ${formatMoney(o.verification.monthlyCostP90, currency)}`);
  if (o.notes.length) L.push("", ...o.notes.map((n) => `> ${n}`));
  return L.join("\n");
}

export function formatHosting(h: HostingReport, currency: string, fx = 1): string {
  const m = (usd: number) => formatMoney(usd * fx, currency);
  if (!h.servers.length) return "_No servers in this design. Add a hosting.server product (hetzner.cloud_cx, digitalocean.droplet...) and place components on it with `host:`._";
  const t = h.totals;
  const L = [
    "### Self-hosting",
    "",
    `**${t.servers} server(s)**, ${formatNumber(t.vcpu)} vCPU / ${formatNumber(t.memGb)} GB · servers ${m(t.serversMonthly)}/month${t.overageMonthly > 0 ? ` + ${m(t.overageMonthly)} traffic overage` : ""} · ops ${formatNumber(t.labourHours)} h/month${t.labourRate > 0 ? ` (${m(t.labourMonthly)} at ${m(t.labourRate)}/h)` : " (not priced: set settings.labourRate)"} · design total ${m(t.designMonthly)}/month`,
  ];
  if (h.availability) L.push(`Estimated availability of the data path: **${formatPct(h.availability.value, 2)}** (≈ ${formatNumber(h.availability.downtimeMinutesPerMonth)} min/month down across ${h.availability.servers.length} server(s) in series).`);
  L.push("", "| Server | Plan | CPU peak / avail | Memory | Disk | Traffic out | Cost/month | Suggestion |", "|---|---|---|---|---|---|---|---|");
  for (const s of h.servers) {
    const cpu = `${formatNumber(s.cpuPeak)} / ${formatNumber(s.availableCpu)} vCPU${s.cpuFactor < 1 ? ` ⚠ ${formatPct(s.cpuFactor)} speed` : ""}`;
    const mem = `${formatNumber(s.memReserved)} / ${formatNumber(s.availableMemGb)} GB${s.memReserved > s.availableMemGb ? " ⚠" : ""}`;
    const disk = `${formatNumber(s.diskUsedGb, 0)} / ${s.diskGb} GB${s.daysToDiskFull !== undefined ? ` (full in ${formatNumber(s.daysToDiskFull, 0)} d)` : ""}`;
    const traffic = `${formatNumber(s.publicOutTbMonth)} TB of ${Number.isFinite(s.trafficTb) ? `${s.trafficTb} TB` : "unmetered"}`;
    const sug = s.suggestion ? `${s.suggestion.delta >= 0 ? "↓" : "↑"} ${s.suggestion.plan} (${s.suggestion.delta >= 0 ? "-" : "+"}${m(Math.abs(s.suggestion.delta))})` : "-";
    L.push(`| ${s.label} | ${s.planTitle} | ${cpu} | ${mem} | ${disk} | ${traffic} | ${m(s.totalMonthly)} | ${sug} |`);
  }
  for (const s of h.servers) {
    L.push("", `**${s.label}** · ${s.planTitle}${s.location ? ` · ${s.location}` : ""} · ${s.vcpu} ${s.dedicatedCpu ? "dedicated" : "shared"} vCPU, ${s.memGb} GB, ${s.diskGb} GB`, "", "| Runs | Image | vCPU | Memory | Disk | CPU at peak | Ops h/month |", "|---|---|---|---|---|---|---|");
    for (const r of s.residents) L.push(`| ${r.label} | \`${r.image ?? "-"}\` | ${formatNumber(r.cpu)} | ${formatNumber(r.memGb)} GB | ${formatNumber(r.diskGb, 0)} GB | ${formatNumber(r.cpuAtPeak)} | ${formatNumber(r.opsHours)} |`);
    if (!s.residents.length) L.push("| _(empty)_ | | | | | | |");
  }
  const prot = h.protection.filter((p) => p.needsBackup);
  if (prot.length) {
    L.push("", "**Data protection**", "", "| Data | Backups | Offsite | RPO | RTO |", "|---|---|---|---|---|");
    for (const p of prot) {
      L.push(`| ${p.label} (${formatNumber(p.dataGb, 0)} GB) | ${p.backups.length ? p.backups.map((b) => `${b.label} → ${b.destination}`).join("; ") : "❌ none"} | ${p.backups.length ? (p.offsite ? "yes" : "no") : "-"} | ${Number.isFinite(p.rpo) ? formatDuration(p.rpo) : "∞"} | ${Number.isFinite(p.rto) ? formatDuration(p.rto) : "∞"} |`);
    }
  }
  if (h.exposure.length) {
    L.push("", "**Internet-facing**", "", ...h.exposure.map((e) => `- ${e.datastore ? "⚠ " : ""}${e.label} on ${e.host}${e.ports.length ? ` (ports ${e.ports.join(", ")})` : ""}: ${e.reason}`));
  }
  const roles = Object.keys(h.roles).sort();
  if (roles.length) L.push("", `Ops coverage: ${roles.map((r) => `${r} (${h.roles[r].length})`).join(", ")}`);
  if (h.unplaced.length) L.push("", `Self-managed but not on a server: ${h.unplaced.join(", ")}`);
  return L.join("\n");
}

// ------------------------------------------------------------------ data engineering planning

const xMult = (m: number) => (Number.isFinite(m) ? `${m >= 10 ? m.toFixed(0) : m.toFixed(2)}×` : "beyond the ladder");

export function formatGuarantees(g: GuaranteeReport): string {
  const icon: Record<Guarantee, string> = { exactly_once: "🟢", effectively_once: "🟢", at_least_once: "🟠", at_most_once: "🔴", best_effort: "🔴" };
  const L = ["### Delivery guarantees", "", g.summary, "", "| Destination | Guarantee | Writes | Duplicates/month | Order | Main origin |", "|---|---|---|---|---|---|"];
  for (const d of g.destinations) {
    const dup = d.visibleDuplicatesPerMonth > 0 ? formatNumber(d.visibleDuplicatesPerMonth) : d.duplicatesPerMonth > 0 ? `0 (dedupes ${formatNumber(d.duplicatesPerMonth)})` : d.occasional && !d.dedupes ? "occasional" : "0";
    const order = d.ordering.required ? (d.ordering.preserved ? "per key ✅" : d.ordering.staleOverwrite ? "❌ stale overwrites" : "❌ lost") : d.ordering.preserved ? "per key" : "none";
    L.push(`| ${d.label} | ${icon[d.guarantee]} ${GUARANTEE_LABELS[d.guarantee]} | ${WRITE_LABELS[d.writes]} | ${dup} | ${order} | ${d.origins[0] ? `${d.origins[0].label}` : "-"} |`);
  }
  const advice = g.destinations.filter((d) => d.advice.length);
  if (advice.length) L.push("", "**What to change**", "", ...advice.flatMap((d) => d.advice.map((a) => `- **${d.label}**: ${a}`)));
  const loss = g.destinations.flatMap((d) => d.loss.filter((l) => l.kind === "by_design" || l.kind === "overload"));
  if (loss.length) L.push("", "**Loss risks**", "", ...[...new Map(loss.map((l) => [l.component + l.reason, l])).values()].map((l) => `- ${l.label}: ${l.reason}${l.perMonth ? ` (~${formatNumber(l.perMonth)} records/month)` : ""}`));
  L.push("", ...g.assumptions.map((a) => `> ${a}`));
  return L.join("\n");
}

export function formatLadder(l: LoadLadderResult): string {
  const L = ["### Load ladder (stress test)", "", l.summary, "", "| Component | Utilisation now | Headroom lost at | Saturates at | Limited by |", "|---|---|---|---|---|"];
  for (const b of l.breaks.slice(0, 12)) L.push(`| ${b.label} | ${formatPct(b.rhoNow)} | ${xMult(b.warnAt)} | ${xMult(b.multiplier)} | ${b.limitedBy || "-"}${b.knob ? ` (raise \`${b.knob}\`)` : ""} |`);
  if (l.sloBreaks.length) L.push("", `**SLOs**: ${l.sloBreaks.map((s) => `${s.slo} fails at ${xMult(s.multiplier)}`).join(", ")}`);
  L.push("", "| Traffic | Records/s at peak | Peak utilisation | Bottleneck | Cost/month | Failing |", "|---|---|---|---|---|---|");
  for (const p of l.points) L.push(`| ×${p.multiplier} | ${formatNumber(p.peakRate)} | ${p.maxRho >= 1 ? "🔴" : p.maxRho >= l.headroom ? "🟠" : "🟢"} ${formatPct(p.maxRho)} | ${p.bottleneck ?? "-"} | ${formatMoney(p.monthlyCost, l.currency)} | ${p.failing.join(", ") || "-"} |`);
  return L.join("\n");
}

export function formatSloBudget(b: SloBudget): string {
  const L = [`### SLO budget: \`${b.slo}\` (${b.type})`, "", b.summary, ""];
  if (!b.items.length) return L.join("\n");
  if (b.type === "deadline") {
    L.push("| Stage | Starts | Ends | Takes | Share |", "|---|---|---|---|---|");
    for (const it of b.items) L.push(`| ${it.label} | ${formatTimeOfDay(it.start ?? 0)} | ${formatTimeOfDay(it.end ?? 0)} | ${formatDuration(it.seconds)} | ${formatPct(it.share)} |`);
  } else {
    L.push(`| Hop | What | Adds | Share |${b.type === "latency" ? " Percentile without it |" : ""}`, `|---|---|---|---|${b.type === "latency" ? "---|" : ""}`);
    for (const it of b.items) L.push(`| ${it.label} | ${it.what} | ${formatDuration(it.seconds)} | ${formatPct(it.share)} |${b.type === "latency" ? ` ${it.without !== undefined ? formatDuration(it.without) : "-"} |` : ""}`);
  }
  return L.join("\n");
}

export function formatCostAllocation(r: CostAllocation): string {
  const c = r.currency;
  const L = ["### Cost allocation", "", r.summary, "", "| Data product | Owner | Cost/month | Share | Per million records | Largest contributors |", "|---|---|---|---|---|---|"];
  for (const p of r.products) L.push(`| ${p.label} | ${p.owner} | ${formatMoney(p.cost, c)} | ${formatPct(p.share)} | ${p.perMillion !== undefined ? formatMoney(p.perMillion, c) : "-"} | ${p.contributors.slice(0, 3).map((x) => `${x.label} ${formatMoney(x.cost, c)}`).join(", ")} |`);
  if (r.teams.length > 1 || r.teams[0]?.team !== "unassigned") {
    L.push("", "| Team | Owns (producer pays) | Consumes (consumer pays) |", "|---|---|---|");
    for (const t of r.teams) L.push(`| ${t.team} | ${formatMoney(t.owns, c)} | ${formatMoney(t.consumes, c)} |`);
  }
  L.push("", `**By family**: ${r.byFamily.map((f) => `${f.label} ${formatMoney(f.cost, c)} (${formatPct(f.share)})`).join(" · ")}`);
  if (r.units.length) L.push("", `**Unit costs**: ${r.units.map((u) => `${formatMoney(u.value, c)} ${u.name}`).join(" · ")}`);
  if (r.labour > 0) L.push("", `Ops labour ${formatMoney(r.labour, c)} of ${formatMoney(r.total, c)} (${formatPct(r.labour / r.total)}).`);
  return L.join("\n");
}

export function formatBackfill(p: BackfillPlan): string {
  const c = p.currency;
  const rate = (r: { rate: number; duration: number; limitedBy?: string; reason?: string }) => (r.rate > 0 && Number.isFinite(r.rate) ? `${formatNumber(r.rate)} records/s → ${formatDuration(r.duration)}${r.reason ? ` (${r.reason})` : ""}` : "no spare capacity");
  const L = [
    `### Backfill from \`${p.from}\`${p.via ? ` through \`${p.via}\`` : ""}`,
    "",
    p.summary,
    "",
    "| Plan | Rate and duration |",
    "|---|---|",
    `| Safe at any time (peak live load) | ${rate(p.safe)} |`,
    `| Off-peak window (average live load) | ${rate(p.offPeak)} |`,
    `| Saturation (live traffic falls behind) | ${rate(p.max)} |`,
  ];
  if (p.boost) L.push(`| ${p.boost.component}.${p.boost.knob} ${p.boost.from} → ${p.boost.to} during the backfill | ${formatNumber(p.boost.rate)} records/s → ${formatDuration(p.boost.duration)}, ≈ ${formatMoney(p.boost.cost, c)} |`);
  L.push("", `One-off cost at ${formatNumber(p.chosen.rate)} records/s (${p.chosenLoad === "avg" ? "off-peak" : "any time"}): **${formatMoney(p.cost, c)}**${p.costByComponent.length ? ` — ${p.costByComponent.slice(0, 4).map((x) => `${x.label} ${formatMoney(x.cost, c)}`).join(", ")}` : ""}`);
  if (p.sloImpact.length) L.push("", "| SLO | Before | During | |", "|---|---|---|---|", ...p.sloImpact.map((s) => `| ${s.slo} | ${fmtSloValue({ value: s.before, unit: s.unit }, c)} | ${fmtSloValue({ value: s.during, unit: s.unit }, c)} | ${s.pass ? "✅" : "❌"} |`));
  return L.join("\n");
}

export function formatExit(e: CloudExitResult): string {
  const L = [`### Cloud exit to ${EXIT_PROVIDERS[e.provider].title}`, ""];
  if (!e.changes.length) return [...L, ...e.notes].join("\n");
  L.push("| Component | Change | From | To | Server |", "|---|---|---|---|---|");
  for (const ch of e.changes.filter((x) => !(x.action === "added" && e.servers.some((s) => s.id === x.component)))) L.push(`| ${ch.label} | ${ch.action} | ${ch.from ?? "-"} | ${ch.to ?? "-"} | ${ch.host ?? "-"} |`);
  L.push("", "| Server | Plan | Runs | Peak vCPU | Memory | Disk | List price |", "|---|---|---|---|---|---|---|");
  for (const s of e.servers) L.push(`| ${s.id} | ${s.title} | ${s.residents.join(", ")} | ${formatNumber(s.cpu)} | ${formatNumber(s.memGb)} GB | ${formatNumber(s.diskGb, 0)} GB | ${formatMoney(s.monthly, "USD")} |`);
  L.push("", ...e.notes.map((n) => `> ${n}`));
  return L.join("\n");
}

export function formatMigration(m: MigrationPlan): string {
  const c = m.currency;
  const L = [
    "### Migration plan",
    "",
    m.summary,
    "",
    `| | ${m.current.name} | ${m.target.name} |`,
    "|---|---|---|",
    `| Monthly TCO | ${formatMoney(m.current.monthly, c)} | ${formatMoney(m.target.monthly, c)} |`,
    `| of which ops labour | ${formatMoney(m.current.labour, c)} | ${formatMoney(m.target.labour, c)} |`,
    "",
  ];
  if (!m.phases.length) return L.join("\n");
  L.push(`One-off: ${formatMoney(m.oneOff.labour, c)} engineering${m.oneOff.egress > 0 ? ` + ${formatMoney(m.oneOff.egress, c)} egress (list price; waivable when leaving AWS/GCP/Azure)` : ""} · dual-running ${formatMoney(m.dualRunCost, c)} · ${formatBytes(m.dataBytes)} to copy · savings after 12/24/36 months: ${formatMoney(m.savings.months12, c)} / ${formatMoney(m.savings.months24, c)} / ${formatMoney(m.savings.months36, c)}`, "");
  L.push("| Phase | Weeks | Effort | Moves | Strategy |", "|---|---|---|---|---|");
  for (const p of m.phases) L.push(`| ${p.title} | ${p.startWeek + 1}–${p.startWeek + p.weeks} | ${formatNumber(p.effortHours)} h | ${p.components.length ? p.components.join(", ") : p.retires.join(", ") || "-"} | ${p.strategy} |`);
  const risks = m.phases.flatMap((p) => p.risks.map((r) => `- **${p.title}**: ${r}`));
  if (risks.length) L.push("", "**Risks**", "", ...risks);
  const ch = m.checks;
  L.push("", `**Target checks**: SLOs passing ${ch.slosBefore} → ${ch.slosAfter}${ch.criticalFindings.length ? ` · ${ch.criticalFindings.length} critical/high findings (${ch.criticalFindings.slice(0, 3).join("; ")})` : ""}${ch.guaranteeChanges.length ? ` · guarantees: ${ch.guaranteeChanges.join("; ")}` : ""}`);
  L.push("", ...m.assumptions.map((a) => `> ${a}`));
  return L.join("\n");
}
