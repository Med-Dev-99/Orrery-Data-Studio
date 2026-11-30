import { stringify } from "yaml";
import { formatDuration, formatMoney, formatNumber, formatPct, formatTimeOfDay, review, type CompareResult, type SimResult } from "@preflight/core";
import { byType, downstreamOf, header, lagAlertSeconds, num, type GenContext } from "../sizing";

interface Rule {
  alert: string;
  expr: string;
  for: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
}

/** Prometheus alert rules whose thresholds come from SLOs, retention and simulated capacity. */
export function alerts(ctx: GenContext): Record<string, string> {
  const rules: Rule[] = [];
  const add = (r: Omit<Rule, "labels"> & { severity: string; component: string }) =>
    rules.push({ alert: r.alert, expr: r.expr, for: r.for, labels: { severity: r.severity, component: r.component, architecture: ctx.arch.name }, annotations: r.annotations });
  for (const c of byType(ctx, "stream.kafka")) {
    const retention = num(c.params, "retention", 3 * 86400);
    const lagSec = lagAlertSeconds(ctx, retention);
    const rate = ctx.peak.byId.get(c.id)!.lambdaIn;
    for (const d of downstreamOf(ctx, c.id)) {
      add({
        alert: `${c.id}_${d.id}_consumer_lag`,
        expr: `sum(kafka_consumergroup_lag{topic="${c.id.replace(/_/g, "-")}", consumergroup="${d.id}"}) > ${Math.round(rate * lagSec)}`,
        for: "2m",
        severity: "page",
        component: d.id,
        annotations: {
          summary: `${d.label} is more than ${formatDuration(lagSec)} behind on ${c.label}`,
          description: `Threshold = peak rate ${formatNumber(rate)}/s × ${formatDuration(lagSec)} (min of 80% of the tightest latency/freshness SLO and 25% of the ${formatDuration(retention)} retention). Data is lost if lag exceeds retention.`,
          runbook: `runbooks/${d.id}.md`,
        },
      });
    }
  }
  for (const c of byType(ctx, "stream.kinesis")) {
    const retention = num(c.params, "retention", 86400);
    add({
      alert: `${c.id}_iterator_age`,
      expr: `max(aws_kinesis_get_records_iterator_age_milliseconds_maximum{stream_name=~".*${c.id.replace(/_/g, "-")}"}) > ${Math.round(lagAlertSeconds(ctx, retention) * 1000)}`,
      for: "5m",
      severity: "page",
      component: c.id,
      annotations: { summary: `Consumers of ${c.label} are falling behind`, description: `Records expire after ${formatDuration(retention)}.`, runbook: `runbooks/${c.id}.md` },
    });
    add({
      alert: `${c.id}_write_throttled`,
      expr: `sum(rate(aws_kinesis_write_provisioned_throughput_exceeded_sum{stream_name=~".*${c.id.replace(/_/g, "-")}"}[5m])) > 0`,
      for: "5m",
      severity: "warn",
      component: c.id,
      annotations: { summary: `${c.label} is throttling producers (shard limits)`, runbook: `runbooks/${c.id}.md` },
    });
  }
  for (const c of byType(ctx, "compute.lambda")) {
    add({ alert: `${c.id}_throttles`, expr: `sum(rate(aws_lambda_throttles_sum{function_name=~".*${c.id.replace(/_/g, "-")}"}[5m])) > 0`, for: "5m", severity: "warn", component: c.id, annotations: { summary: `${c.label} hits its concurrency limit`, runbook: `runbooks/${c.id}.md` } });
  }
  for (const c of byType(ctx, "compute.flink")) {
    add({ alert: `${c.id}_backpressured`, expr: `max(flink_taskmanager_job_task_backPressuredTimeMsPerSecond{job_name="${c.id}"}) > 500`, for: "5m", severity: "warn", component: c.id, annotations: { summary: `${c.label} is backpressured >50% of the time`, runbook: `runbooks/${c.id}.md` } });
    add({ alert: `${c.id}_checkpoint_slow`, expr: `max(flink_jobmanager_job_lastCheckpointDuration{job_name="${c.id}"}) > ${Math.round(num(c.params, "checkpointInterval", 60) * 500)}`, for: "10m", severity: "warn", component: c.id, annotations: { summary: `${c.label} checkpoints take more than half the interval`, runbook: `runbooks/${c.id}.md` } });
  }
  for (const q of byType(ctx, "queue.sqs")) {
    const isDlq = ctx.topo.inFlows.get(q.id)?.some((f) => f.port === "errors");
    if (isDlq) add({ alert: `${q.id}_not_empty`, expr: `max(aws_sqs_approximate_number_of_messages_visible_average{queue_name=~".*${q.id.replace(/_/g, "-")}"}) > 0`, for: "5m", severity: "warn", component: q.id, annotations: { summary: `Records are landing in the dead-letter queue ${q.label}`, runbook: `runbooks/${q.id}.md` } });
  }
  for (const s of ctx.arch.slos) {
    if (s.type === "latency") {
      add({
        alert: `slo_${s.name}_burn`,
        expr: `histogram_quantile(${s.quantile}, sum by (le) (rate(preflight_e2e_latency_seconds_bucket{slo="${s.name}"}[10m]))) > ${s.threshold}`,
        for: "10m",
        severity: "page",
        component: s.to!,
        annotations: { summary: `SLO ${s.name} breached: p${s.quantile * 100} latency above ${formatDuration(s.threshold)}`, description: "Emit preflight_e2e_latency_seconds from the consumer (now - record creation time)." },
      });
    }
    if (s.type === "deadline") {
      const warn = Math.max(0, s.threshold - 1800);
      add({
        alert: `slo_${s.name}_at_risk`,
        // Fires after (deadline - 30m) when the last success is older than today's midnight.
        expr: `(time() - preflight_batch_last_success_timestamp_seconds{job="${s.target}"}) > (time() % 86400) and on() (vector(time() % 86400) > ${warn})`,
        for: "1m",
        severity: "page",
        component: s.target!,
        annotations: { summary: `${s.target} has not finished and the ${formatTimeOfDay(s.threshold)} deadline is 30 minutes away` },
      });
    }
    if (s.type === "freshness") {
      add({ alert: `slo_${s.name}_stale`, expr: `time() - preflight_data_freshness_timestamp_seconds{component="${s.target}"} > ${Math.round(s.threshold * 0.8)}`, for: "5m", severity: "warn", component: s.target!, annotations: { summary: `Data in ${s.target} is ${formatDuration(s.threshold * 0.8)} old (SLO ${formatDuration(s.threshold)})` } });
    }
  }
  return {
    "observability/prometheus-rules.yaml": `${header(ctx, "Prometheus alert rules")}\n${stringify({ groups: [{ name: `${ctx.prefix}-preflight`, rules }] }, { lineWidth: 160 })}`,
    "observability/grafana-dashboard.json": JSON.stringify(grafana(ctx), null, 2),
  };
}

function grafana(ctx: GenContext): unknown {
  let id = 1;
  const panels: unknown[] = [];
  let y = 0;
  const panel = (title: string, expr: string, unit: string, x: number) => {
    panels.push({ id: id++, type: "timeseries", title, gridPos: { x, y, w: 12, h: 8 }, fieldConfig: { defaults: { unit } }, targets: [{ refId: "A", expr, datasource: { type: "prometheus", uid: "${DS_PROMETHEUS}" } }] });
  };
  for (const c of ctx.arch.components) {
    if (c.type.kind === "pool" || c.type.kind === "source") continue;
    const n = ctx.peak.byId.get(c.id)!;
    panel(`${c.label} — throughput (designed peak ${formatNumber(n.lambdaIn)}/s, capacity ${Number.isFinite(n.mu) ? formatNumber(n.mu) : "∞"}/s)`, `sum(rate(preflight_records_total{component="${c.id}"}[1m]))`, "ops", 0);
    panel(`${c.label} — lag / latency`, `max(preflight_lag_seconds{component="${c.id}"})`, "s", 12);
    y += 8;
  }
  return { title: `Preflight — ${ctx.arch.name}`, uid: `preflight-${ctx.prefix}`.slice(0, 40), schemaVersion: 39, time: { from: "now-24h", to: "now" }, templating: { list: [{ name: "DS_PROMETHEUS", type: "datasource", query: "prometheus" }] }, panels };
}

/** One runbook per component: failure modes from the catalog plus evidence from review/simulation. */
export function runbooks(ctx: GenContext, sim?: SimResult): Record<string, string> {
  const out: Record<string, string> = {};
  const rv = review(ctx.arch);
  for (const c of ctx.arch.components) {
    if (c.type.kind === "source") continue;
    const n = ctx.peak.byId.get(c.id)!;
    const findings = rv.findings.filter((f) => f.component === c.id);
    const node = sim?.nodes.find((x) => x.id === c.id);
    const events = sim?.events.filter((e) => e.component === c.id && e.severity !== "info").slice(0, 5) ?? [];
    const L = [
      `# Runbook: ${c.label} (\`${c.id}\`)`,
      "",
      `**Type**: ${c.preset ? `${c.preset.title} (${c.preset.vendor}), modelled as ${c.type.title}` : c.type.title} — ${c.type.description}`,
      "",
      "## Design envelope",
      "",
      `- Peak input: ${formatNumber(n.lambdaIn)}/s; capacity ${Number.isFinite(n.mu) ? `${formatNumber(n.mu)}/s` : "not limiting"} (${n.limitedBy || "n/a"}); peak utilisation ${formatPct(n.rho)}.`,
      `- Monthly cost (model): ${formatMoney(ctx.avg.byId.get(c.id)!.monthlyCost, ctx.arch.settings.currency)}.`,
      node ? `- Simulated (${sim!.scenario}): peak load ${formatPct(node.peakOfferedLoad)}, max lag ${formatDuration(node.maxLagSeconds)}, health ${node.health}.` : "",
      "",
      "## Known failure modes",
      "",
      ...(c.type.failureModes.length ? c.type.failureModes.map((f) => `### ${f.title}\n\n- **Symptom**: ${f.symptom}\n- **Mitigation**: ${f.mitigation}\n`) : ["_No catalogued failure modes._", ""]),
      findings.length ? "## Open design findings\n" : "",
      ...findings.map((f) => `- **${f.severity}** ${f.title} — ${f.recommendation}`),
      events.length ? "\n## Seen in simulation\n" : "",
      ...events.map((e) => `- \`${formatDuration(e.t)}\` ${e.message}`),
      "",
      "## First response",
      "",
      "1. Check the component dashboard (observability/grafana-dashboard.json) for throughput vs designed capacity.",
      "2. Check upstream lag: how much time is left before retention or producer buffers overflow? (`preflight blast <spec> " + c.id + "`)",
      "3. Scale along the capacity knob noted above, or shed non-critical load; then confirm lag decreases.",
      "",
    ];
    out[`runbooks/${c.id}.md`] = L.filter((l) => l !== "").join("\n").replace(/\n(#+ )/g, "\n\n$1") + "\n";
  }
  return out;
}

export function adr(ctx: GenContext, opts: { context?: string; comparison?: CompareResult; decision?: string; sim?: SimResult } = {}): Record<string, string> {
  const rv = review(ctx.arch);
  const cur = ctx.arch.settings.currency;
  const L = [
    `# ADR: ${ctx.arch.name}`,
    "",
    `- **Status**: proposed`,
    `- **Date**: ${new Date().toISOString().slice(0, 10)}`,
    `- **Deciders**: ${ctx.arch.spec.owner ?? "data platform team"}`,
    "",
    "## Context",
    "",
    opts.context ?? ctx.arch.description ?? "_Describe the problem and constraints._",
    "",
    "## Decision",
    "",
    opts.decision ?? `Adopt the \`${ctx.arch.name}\` design: ${ctx.arch.components.length} components, ${ctx.arch.flows.length} flows.`,
    "",
    "## Evidence (Preflight)",
    "",
    `- Modelled monthly cost: **${formatMoney(ctx.avg.monthlyCost, cur)}**; peak utilisation ${formatPct(ctx.peak.maxRho)}${ctx.peak.bottleneck ? ` (bottleneck ${ctx.peak.bottleneck.id})` : ""}.`,
    ...ctx.peak.slos.map((s) => `- SLO \`${s.name}\`: ${s.pass ? "meets" : "**misses**"} at peak — ${s.detail}.`),
    opts.sim ? `- Simulation \`${opts.sim.scenario}\`: ${opts.sim.slos.map((s) => `${s.name} ${s.pass ? "✅" : "❌"}`).join(", ")}; ${formatNumber(opts.sim.lost.total)} records lost.` : "",
    `- Design review: ${rv.summary}.`,
    "",
    opts.comparison ? "## Alternatives considered\n" : "",
    ...(opts.comparison
      ? [
          "| Design | Cost/month | Peak utilisation | SLOs | Score |",
          "|---|---|---|---|---|",
          ...opts.comparison.entries.map((e) => `| ${e.name}${e.name === opts.comparison!.recommended ? " (chosen)" : ""} | ${formatMoney(e.monthlyCost, cur)} | ${formatPct(e.maxRho)} | ${e.allSlosProbability !== undefined ? formatPct(e.allSlosProbability) : `${e.slosPassed}/${e.slosTotal}`} | ${e.score} |`),
          "",
          opts.comparison.rationale,
          "",
        ]
      : []),
    "## Consequences and risks",
    "",
    ...rv.findings.filter((f) => f.severity !== "info").slice(0, 8).map((f) => `- ${f.title} (${f.severity}): ${f.recommendation}`),
    "",
    "## Assumptions to validate",
    "",
    ...ctx.arch.components.flatMap((c) => Object.keys(c.distributions).filter((k) => !c.explicit.includes(k)).map((k) => `- \`${c.id}.${k}\` uses a catalog default; calibrate it with a load test or production metrics.`)).slice(0, 10),
    "",
  ];
  return { [`docs/adr-${ctx.prefix}.md`]: L.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n") };
}
