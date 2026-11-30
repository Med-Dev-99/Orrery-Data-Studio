import { bool, num, str } from "../catalog/common";
import type { ParamDef } from "../catalog/types";
import type { SpecPatch } from "../spec/patch";
import type { ResolvedArchitecture, ResolvedComponent } from "../spec/types";
import { buildTopology, upstreamPartitions } from "../engine/graph";
import { formatDuration, formatMoney, formatNumber, formatPct, formatTimeOfDay } from "../units";
import { analyze, type AnalyticResult, type NodeAnalysis } from "./analytic";
import { lineage, residencyViolations } from "./governance";
import { analyzeHosting } from "../hosting/analysis";
import { hostingFindings } from "../hosting/review";
import { guarantees } from "./guarantees";

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type FindingCategory = "reliability" | "performance" | "cost" | "governance" | "data-quality" | "operability";

export interface Finding {
  id: string;
  rule: string;
  severity: Severity;
  category: FindingCategory;
  component?: string;
  title: string;
  detail: string;
  recommendation: string;
  evidence: Record<string, string | number>;
  fix?: { description: string; patches: SpecPatch[] };
}

export interface ReviewResult {
  findings: Finding[];
  score: number;
  peak: AnalyticResult;
  avg: AnalyticResult;
  summary: string;
}

const WEIGHT: Record<Severity, number> = { critical: 25, high: 10, medium: 4, low: 1, info: 0 };
const ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** The main capacity knob of a component (first tunable integer param). */
export function capacityKnob(c: ResolvedComponent): ParamDef | undefined {
  const preferred = ["parallelism", "replicas", "executors", "tasks", "nodes", "concurrencyLimit", "concurrency", "shards", "brokers", "throttleRate"];
  for (const key of preferred) {
    const d = c.type.params.find((p) => p.key === key && p.tunable);
    if (d) return d;
  }
  return c.type.params.find((p) => p.tunable && (p.kind === "integer" || p.kind === "rate"));
}

function roundKnob(def: ParamDef, v: number): number {
  const t = def.tunable!;
  let x = Math.min(t.max, Math.max(t.min, v));
  if (t.scale === "pow2") x = Math.pow(2, Math.ceil(Math.log2(Math.max(1, x))));
  else if (t.step) x = Math.ceil(x / t.step) * t.step;
  return Math.min(t.max, x);
}

/** Static + analytic design review. Every finding carries evidence and, when possible, an automatic fix. */
export function review(arch: ResolvedArchitecture, opts: { scenario?: string } = {}): ReviewResult {
  const peak = analyze(arch, { scenario: opts.scenario, load: "peak" });
  const avg = analyze(arch, { scenario: opts.scenario, load: "avg" });
  const topo = buildTopology(arch);
  const headroom = arch.settings.headroom;
  const findings: Finding[] = [];
  const add = (f: Omit<Finding, "id">) => findings.push({ ...f, id: `${f.rule}${f.component ? `:${f.component}` : ""}` });
  const total = avg.monthlyCost || 1;

  for (const c of arch.components) {
    const n = peak.byId.get(c.id)!;
    const k = c.type.kind;
    const p = c.params;
    // ---- capacity
    if ((k === "server" || k === "sink" || k === "log") && n.lambdaIn > 0 && Number.isFinite(n.mu)) {
      if (n.rho >= 1) {
        add({
          rule: "saturated",
          severity: "critical",
          category: "performance",
          component: c.id,
          title: `${c.label} cannot keep up at peak`,
          detail: `Peak demand ${formatNumber(n.lambdaIn)}/s exceeds capacity ${formatNumber(n.mu)}/s (${formatPct(n.rho)} utilisation, limited by ${n.limitedBy || "capacity"}). Backlogs grow without bound during the peak.`,
          recommendation: capacityRecommendation(c, n, headroom),
          evidence: { demand: Math.round(n.lambdaIn), capacity: Math.round(n.mu), utilisation: Number(n.rho.toFixed(2)) },
          fix: scaleFix(arch, topo, c, n, headroom),
        });
      } else if (n.rho >= headroom) {
        add({
          rule: "low-headroom",
          severity: "high",
          category: "performance",
          component: c.id,
          title: `${c.label} runs hot at peak (${formatPct(n.rho)})`,
          detail: `Above the ${formatPct(headroom)} headroom target: bursts, slow consumers or a lost instance will push it over capacity.`,
          recommendation: capacityRecommendation(c, n, headroom),
          evidence: { utilisation: Number(n.rho.toFixed(2)), headroomTarget: headroom },
          fix: scaleFix(arch, topo, c, n, headroom),
        });
      } else if (!c.host && n.rho < 0.2 && n.monthlyCost > Math.max(50, total * 0.05) && capacityKnob(c) && capacityKnob(c)!.key !== "prefixes" && c.type.kind !== "log") {
        const knob = capacityKnob(c);
        const cur = knob ? num(p, knob.key, 0) : 0;
        const target = knob && cur > 0 ? roundKnob(knob, Math.max(knob.tunable!.min, Math.ceil((cur * n.rho) / 0.6))) : undefined;
        add({
          rule: "overprovisioned",
          severity: "low",
          category: "cost",
          component: c.id,
          title: `${c.label} is mostly idle (${formatPct(n.rho)} at peak)`,
          detail: `It costs ${formatMoney(n.monthlyCost, arch.settings.currency)}/month and uses ${formatPct(n.rho)} of its capacity even at peak.`,
          recommendation: knob && target !== undefined && target < cur ? `Reduce ${knob.key} from ${cur} to ${target} (≈60% peak utilisation), or let the optimizer search.` : "Downsize or share it with another workload.",
          evidence: { utilisation: Number(n.rho.toFixed(3)), monthlyCost: Math.round(n.monthlyCost) },
          fix: knob && target !== undefined && target < cur ? { description: `set ${c.id}.${knob.key} = ${target}`, patches: [{ op: "setParam", component: c.id, param: knob.key, value: target }] } : undefined,
        });
      }
    }
    // ---- dashboards
    if (n.queryP95 !== undefined && n.queryP95 > 10 && !arch.slos.some((s) => s.type === "query_latency" && s.target === c.id)) {
      add({
        rule: "slow-dashboards",
        severity: Number.isFinite(n.queryP95) ? "medium" : "high",
        category: "performance",
        component: c.id,
        title: `${c.label} queries take ${Number.isFinite(n.queryP95) ? `~${formatDuration(n.queryP95)}` : "forever"} at p95`,
        detail: `At peak activity each query scans ${formatNumber(num(p, "queryScan", 1e9) / 1e9)} GB on ${str(p, "warehouse")}.`,
        recommendation: "Use a larger or multi-cluster BI warehouse, pre-aggregate, or add a query_latency SLO so the optimizer protects it.",
        evidence: { queryP95: Number.isFinite(n.queryP95) ? Number(n.queryP95.toFixed(2)) : "unbounded" },
      });
    }
    // ---- partitions
    if (c.type.partitionedConsumer) {
      const up = upstreamPartitions(arch, topo, c.id);
      const inst = c.type.model.instances?.(p) ?? 1;
      const auto = c.type.model.autoscale?.(p);
      const maxInst = auto ? auto.max : inst;
      if (up.partitions !== undefined && up.log && maxInst > up.partitions && c.type.type !== "compute.lambda") {
        add({
          rule: "partition-ceiling",
          severity: "medium",
          category: "performance",
          component: c.id,
          title: `${c.label} can use at most ${up.partitions} instances`,
          detail: `${up.log.label} has ${up.partitions} partitions, but ${c.label} is configured for up to ${maxInst} instances: the extra ones sit idle and scaling stops at the partition count.`,
          recommendation: `Increase ${up.log.id} partitions to at least ${maxInst} (partitions can be added, never removed), or cap instances at ${up.partitions}.`,
          evidence: { partitions: up.partitions, maxInstances: maxInst },
          fix: up.log.type.params.some((d) => d.key === "partitions")
            ? { description: `set ${up.log.id}.partitions = ${pow2(maxInst)}`, patches: [{ op: "setParam", component: up.log.id, param: "partitions", value: pow2(maxInst) }] }
            : undefined,
        });
      }
    }
    if (n.hotShare !== undefined && n.instances > 1 && n.hotShare > 2 / Math.max(1, n.partitions ? Math.min(n.instances, n.partitions) : n.instances) && n.lambdaIn > 0) {
      add({
        rule: "hot-key",
        severity: n.limitedBy.startsWith("hot") ? "high" : "medium",
        category: "performance",
        component: c.id,
        title: `Skewed keys concentrate load on one ${c.label} instance`,
        detail: `The busiest instance handles ${formatPct(n.hotShare, 1)} of traffic instead of an even ${formatPct(1 / Math.max(1, n.instances), 1)}. Adding instances does not help the hot one.`,
        recommendation: "Salt hot keys, pre-aggregate locally (two-phase aggregation) or choose a higher-cardinality partition key.",
        evidence: { hotShare: Number(n.hotShare.toFixed(4)), instances: n.instances },
      });
    }
    // ---- error handling
    if ((k === "server" || k === "sink") && c.type.ports.includes("errors")) {
      const hasErr = (topo.outFlows.get(c.id) ?? []).some((f) => f.port === "errors");
      const errRate = num(p, "errorRate", 0);
      const consumesLog = (topo.inFlows.get(c.id) ?? []).some((f) => arch.byId.get(f.from)!.type.kind === "log");
      if (!hasErr && (errRate > 0 || consumesLog)) {
        const dlqId = uniqueId(arch, `${c.id}_dlq`);
        add({
          rule: "missing-dlq",
          severity: errRate > 0 ? "high" : "medium",
          category: "data-quality",
          component: c.id,
          title: `${c.label} has no dead-letter route`,
          detail:
            errRate > 0
              ? `${formatPct(errRate, 2)} of records fail and are silently dropped.`
              : "A single poison message will either be dropped or block its partition (stuck consumer) until someone intervenes.",
          recommendation: `Route the errors port to a dead-letter queue and alert on its depth.`,
          evidence: { errorRate: errRate },
          fix: {
            description: `add ${dlqId} (${c.host ? `rabbitmq on ${c.host}` : "queue.sqs"}) and flow ${c.id}.errors -> ${dlqId}`,
            patches: [
              c.host
                ? { op: "addComponent", id: dlqId, component: { type: "rabbitmq", label: `${c.label} DLQ`, host: c.host, params: { retention: "14d" } } }
                : { op: "addComponent", id: dlqId, component: { type: "queue.sqs", label: `${c.label} DLQ`, params: { retention: "14d" } } },
              { op: "addFlow", flow: `${c.id}.errors -> ${dlqId}` },
            ],
          },
        });
      }
    }
    // ---- retention
    if (c.type.family === "stream" && c.type.model.log) {
      const retention = c.type.model.log.retention(p);
      if (retention < 24 * 3600 && (topo.outFlows.get(c.id) ?? []).length > 0) {
        add({
          rule: "short-retention",
          severity: retention < 6 * 3600 ? "high" : "medium",
          category: "reliability",
          component: c.id,
          title: `${c.label} keeps data only ${formatDuration(retention)}`,
          detail: `Any consumer outage or backlog older than ${formatDuration(retention)} permanently loses data. Night or weekend incidents easily exceed this.`,
          recommendation: "Keep at least 1-3 days (Kinesis extended retention, Kafka retention.ms) so on-call has time to recover.",
          evidence: { retentionSeconds: retention },
          fix: { description: `set ${c.id}.retention = 3d`, patches: [{ op: "setParam", component: c.id, param: "retention", value: "3d" }] },
        });
      }
    }
    // ---- single points of failure (self-hosted components are judged by the hosting rules)
    const spof = c.host ? undefined : spofReason(c);
    if (spof) {
      add({
        rule: "single-point-of-failure",
        severity: "high",
        category: "reliability",
        component: c.id,
        title: `${c.label} is a single point of failure`,
        detail: spof.detail,
        recommendation: spof.recommendation,
        evidence: { reason: spof.detail },
        fix: spof.patches ? { description: spof.recommendation, patches: spof.patches } : undefined,
      });
    }
    // ---- retry storms
    if (num(p, "timeout", 0) > 0 && num(p, "retries", 0) >= 2 && n.rho >= 0.7) {
      add({
        rule: "retry-storm-risk",
        severity: "high",
        category: "reliability",
        component: c.id,
        title: `Retry storm risk on ${c.label}`,
        detail: `Callers time out after ${formatDuration(num(p, "timeout"))} and retry ${num(p, "retries")}× while the service runs at ${formatPct(n.rho)} at peak: one slowdown can multiply load and keep it overloaded (metastable failure).`,
        recommendation: "Use retry budgets (≤10% extra load), exponential backoff with jitter, and load shedding; add capacity headroom.",
        evidence: { retries: num(p, "retries"), utilisation: Number(n.rho.toFixed(2)) },
        fix: { description: `set ${c.id}.retries = 1`, patches: [{ op: "setParam", component: c.id, param: "retries", value: 1 }] },
      });
    }
    // ---- storage layout
    if (c.typeId === "storage.iceberg" && !bool(p, "compaction")) {
      const amp = c.type.model.log!.readAmplification?.(p, avg.byId.get(c.id)!.bytesIn) ?? 1;
      if (amp > 1.5) {
        add({
          rule: "small-files",
          severity: amp > 4 ? "high" : "medium",
          category: "performance",
          component: c.id,
          title: `${c.label} accumulates small files (${amp.toFixed(1)}× read amplification)`,
          detail: `Commits every ${formatDuration(num(p, "commitInterval", 60))} with ${num(p, "writers", 4)} writers produce small files; every reader pays ~${amp.toFixed(1)}× more time and requests.`,
          recommendation: "Enable compaction (rewrite to the target file size) or commit less often with fewer writers.",
          evidence: { readAmplification: Number(amp.toFixed(2)) },
          fix: { description: `set ${c.id}.compaction = true`, patches: [{ op: "setParam", component: c.id, param: "compaction", value: true }] },
        });
      }
    }
    if (c.typeId === "storage.s3" && num(p, "objectSize", 64e6) < 16e6) {
      add({
        rule: "small-objects",
        severity: "medium",
        category: "cost",
        component: c.id,
        title: `${c.label} stores small objects`,
        detail: `Average objects of ${formatNumber(num(p, "objectSize") / 1e6)} MB inflate request costs and slow every scan.`,
        recommendation: "Buffer to 64-256 MB objects (Firehose buffer size, writer flush interval) or compact.",
        evidence: { objectSizeBytes: num(p, "objectSize") },
      });
    }
    if (c.typeId === "ingest.firehose") {
      const a = avg.byId.get(c.id)!;
      const size = a.lambdaIn > 0 ? a.bytesIn / a.lambdaIn : 0;
      if (size > 0 && size < 2500) {
        add({
          rule: "firehose-rounding",
          severity: "low",
          category: "cost",
          component: c.id,
          title: `${c.label} pays for 5 KB per ${Math.round(size)} B record`,
          detail: `Ingestion is billed in 5 KB increments: ~${formatPct(1 - size / 5000)} of the bill is rounding.`,
          recommendation: "Aggregate records before sending (KPL aggregation, batching producers).",
          evidence: { recordBytes: Math.round(size) },
        });
      }
    }
    // ---- warehouses
    if (c.type.model.warehouse && c.typeId !== "warehouse.bigquery") {
      const S = c.type.model.warehouse.autoSuspend(p);
      if (S > 300) {
        add({
          rule: "auto-suspend",
          severity: "medium",
          category: "cost",
          component: c.id,
          title: `${c.label} stays up ${formatDuration(S)} after the last query`,
          detail: `Every burst of work is followed by ${formatDuration(S)} of idle billing.`,
          recommendation: "Set auto-suspend to 60s for transformation warehouses (keep longer only where the cache matters for BI).",
          evidence: { autoSuspendSeconds: S },
          fix: { description: `set ${c.id}.autoSuspend = 60s`, patches: [{ op: "setParam", component: c.id, param: c.typeId === "warehouse.databricks_sql" ? "autoStop" : "autoSuspend", value: "60s" }] },
        });
      }
      const users = arch.components.filter((x) => x.type.model.queries && str(x.params, "warehouse", "") === c.id);
      const jobs = arch.components.filter((x) => x.type.model.batch?.poolParam && str(x.params, x.type.model.batch.poolParam, "") === c.id);
      if (users.length > 0 && jobs.length > 0) {
        add({
          rule: "shared-warehouse",
          severity: "medium",
          category: "performance",
          component: c.id,
          title: `Dashboards and transformations share ${c.label}`,
          detail: `${users.map((u) => u.label).join(", ")} query the warehouse that also runs ${jobs.length} batch job(s): dashboards slow down while models build.`,
          recommendation: "Use a dedicated BI warehouse (or multi-cluster) and a separate transform warehouse.",
          evidence: { dashboards: users.length, jobs: jobs.length },
        });
      }
    }
    // ---- batch
    if (k === "batch") {
      const b = peak.batch.find((x) => x.id === c.id)!;
      if (b.failureReason) {
        add({
          rule: "batch-will-fail",
          severity: "critical",
          category: "reliability",
          component: c.id,
          title: `${c.label} will fail`,
          detail: b.failureReason,
          recommendation: str(p, "engine", "") === "pandas" ? "Switch to Polars/DuckDB, process in chunks, or add memory." : "Give the job more resources.",
          evidence: { inputBytes: Math.round(b.inputBytes) },
          fix: str(p, "engine", "") === "pandas" ? { description: `set ${c.id}.engine = duckdb`, patches: [{ op: "setParam", component: c.id, param: "engine", value: "duckdb" }] } : undefined,
        });
      }
      if (b.duration > b.period) {
        add({
          rule: "batch-overrun",
          severity: "high",
          category: "performance",
          component: c.id,
          title: `${c.label} takes longer than its schedule`,
          detail: `A run takes ~${formatDuration(b.duration)} but is scheduled every ${formatDuration(b.period)}: runs overlap or are skipped and data falls behind.`,
          recommendation: "Add resources, make the model incremental, or lower the frequency.",
          evidence: { durationSeconds: Math.round(b.duration), periodSeconds: b.period },
        });
      }
    }
  }

  // ---- cost hotspots
  for (const c of arch.components) {
    const cost = avg.costByComponent[c.id] ?? 0;
    if (avg.monthlyCost > 1000 && cost / avg.monthlyCost > 0.4) {
      const hint =
        c.typeId === "ingest.gateway"
          ? "Batch events per request (SDK batching) or use a load balancer + collector instead of a per-request priced gateway."
          : c.type.family === "warehouse"
            ? "Check auto-suspend, size per workload and full-refresh models; the optimizer can search sizes."
            : "Validate the price assumptions (settings.prices / costFactor) and run the optimizer.";
      add({
        rule: "cost-hotspot",
        severity: "low",
        category: "cost",
        component: c.id,
        title: `${c.label} is ${formatPct(cost / avg.monthlyCost)} of the bill`,
        detail: `${formatMoney(cost, arch.settings.currency)} of ${formatMoney(avg.monthlyCost, arch.settings.currency)} per month.`,
        recommendation: hint,
        evidence: { monthlyCost: Math.round(cost), share: Number((cost / avg.monthlyCost).toFixed(3)) },
      });
    }
  }

  // ---- SLOs (analytic, at peak)
  for (const s of peak.slos) {
    if (s.pass) continue;
    const sev: Severity = s.type === "cost" ? "high" : s.type === "availability" ? "medium" : "critical";
    add({
      rule: `slo-${s.type}`,
      severity: sev,
      category: s.type === "cost" ? "cost" : "reliability",
      component: arch.slos.find((x) => x.name === s.name)?.target ?? arch.slos.find((x) => x.name === s.name)?.to,
      title: `SLO "${s.name}" fails at peak load`,
      detail: s.detail,
      recommendation: s.type === "deadline" ? "Start earlier, add warehouse capacity, or make upstream models incremental." : "Address the saturated or slow components on the path (see related findings), then verify with Monte Carlo.",
      evidence: { value: Number.isFinite(s.value) ? Number(s.value.toFixed(3)) : "unbounded", threshold: s.threshold },
    });
  }
  for (const s of peak.slos) {
    if (s.type === "deadline" && s.pass && Number.isFinite(s.value) && s.threshold - s.value < 0.15 * Math.max(3600, s.threshold)) {
      add({
        rule: "deadline-margin",
        severity: "medium",
        category: "reliability",
        component: arch.slos.find((x) => x.name === s.name)?.target,
        title: `Little margin before "${s.name}" deadline`,
        detail: `Estimated finish ${formatTimeOfDay(s.value)} vs deadline ${formatTimeOfDay(s.threshold)}: a retry or a slow upstream will miss it.`,
        recommendation: "Run Monte Carlo to get the miss probability; add margin with more capacity or an earlier start.",
        evidence: { finish: formatTimeOfDay(s.value), deadline: formatTimeOfDay(s.threshold) },
      });
    }
  }
  if (arch.slos.length === 0) {
    add({
      rule: "no-slos",
      severity: "info",
      category: "operability",
      title: "No SLOs defined",
      detail: "Without latency, freshness or deadline objectives the simulator can only report raw metrics.",
      recommendation: "Add at least one freshness or latency SLO per data product, plus a data_loss and cost SLO.",
      evidence: {},
    });
  }

  // ---- governance
  const lin = lineage(arch);
  for (const v of residencyViolations(arch, lin)) {
    add({
      rule: "pii-residency",
      severity: "critical",
      category: "governance",
      component: v.component,
      title: `Personal data from ${v.origin} leaves ${v.residency.toUpperCase()}`,
      detail: `${arch.byId.get(v.component)!.label} runs in ${v.region} but receives unmasked personal data that must stay in ${v.residency.toUpperCase()}.`,
      recommendation: "Mask/tokenize before the transfer, move the component in-region, or document the transfer mechanism (SCCs) and DPA.",
      evidence: { region: v.region, residency: v.residency },
    });
  }
  for (const e of lin.values()) {
    const c = arch.byId.get(e.id)!;
    if (e.piiOrigins.length === 0) continue;
    if ((c.type.family === "serving" || c.type.external) && !c.type.masksPii) {
      const upstream = (topo.inFlows.get(c.id) ?? [])[0]?.from;
      const maskId = uniqueId(arch, `${c.id}_masking`);
      add({
        rule: c.type.external ? "pii-external" : "pii-unmasked",
        severity: c.type.external && !bool(c.params, "dpa") ? "critical" : "high",
        category: "governance",
        component: c.id,
        title: c.type.external ? `Personal data sent to external ${c.label}` : `${c.label} exposes unmasked personal data`,
        detail: `Unmasked personal data from ${e.piiOrigins.join(", ")} reaches ${c.label}${c.type.external ? (bool(c.params, "dpa") ? " (DPA in place)" : " without a data processing agreement") : ""}.`,
        recommendation: "Pseudonymise upstream (tokenization keeps joins working) or restrict columns.",
        evidence: { origins: e.piiOrigins.join(", ") },
        fix: upstream
          ? {
              description: `insert ${maskId} (governance.pii_masking) before ${c.id}`,
              patches: [{ op: "insertBetween", from: upstream, to: c.id, id: maskId, component: { type: "governance.pii_masking", label: `Mask PII for ${c.label}` } }],
            }
          : undefined,
      });
    }
    if (e.stores && c.type.model.log) {
      const retention = c.type.model.log.retention(c.params);
      const policy = Math.min(...e.piiOrigins.map((o) => arch.byId.get(o)!.data.retention ?? Infinity));
      if (!Number.isFinite(retention) || retention > policy) {
        add({
          rule: "pii-retention",
          severity: "medium",
          category: "governance",
          component: c.id,
          title: `${c.label} keeps personal data ${Number.isFinite(retention) ? formatDuration(retention) : "forever"}`,
          detail: Number.isFinite(policy) ? `Policy allows ${formatDuration(policy)}.` : "No retention limit for personal data (storage limitation principle).",
          recommendation: "Set a lifecycle/retention policy or store only pseudonymised data long-term.",
          evidence: { retention: Number.isFinite(retention) ? retention : "unlimited" },
          fix: Number.isFinite(policy) ? { description: `set ${c.id}.retention = ${formatDuration(policy)}`, patches: [{ op: "setParam", component: c.id, param: "retention", value: policy }] } : undefined,
        });
      }
    }
  }

  // ---- self-hosting: servers, disks, traffic, backups, exposure
  hostingFindings(arch, analyzeHosting(arch, { scenario: opts.scenario, peak, avg }), peak, add);

  // ---- delivery guarantees (duplicates and ordering)
  const g = guarantees(arch, { scenario: opts.scenario, peak, avg });
  for (const d of g.destinations) {
    const fixFor = (desc: string): Finding["fix"] =>
      d.transactionalFix
        ? { description: `set ${d.transactionalFix}.outputGuarantee = exactly_once`, patches: [{ op: "setParam", component: d.transactionalFix, param: "outputGuarantee", value: "exactly_once" }] }
        : { description: desc, patches: [{ op: "setParam", component: d.id, param: "writes", value: "idempotent" }] };
    const top = d.origins[0];
    if (d.sideEffect && !d.dedupes && (d.visibleDuplicatesPerMonth >= 1 || d.occasional)) {
      add({
        rule: "duplicate-side-effects",
        severity: d.visibleDuplicatesPerMonth >= 100 ? "high" : "medium",
        category: "data-quality",
        component: d.id,
        title: d.visibleDuplicatesPerMonth >= 1 ? `${d.label} acts on ~${formatNumber(d.visibleDuplicatesPerMonth)} duplicates a month` : `${d.label} can act on duplicate records`,
        detail: `Every copy that reaches ${d.label} triggers it again (notifications, API calls). ${top ? `Duplicates come from ${top.label}: ${top.reason}.` : ""}`,
        recommendation: d.advice[0] ?? "Send a deduplication key so repeats collapse.",
        evidence: { duplicatesPerMonth: Math.round(d.visibleDuplicatesPerMonth), guarantee: d.guarantee },
        fix: fixFor(`set ${d.id}.writes = idempotent (deduplication key on every call)`),
      });
    } else if (!d.sideEffect && !d.dedupes && d.visibleDuplicatesPerMonth >= 1 && arch.byId.get(d.id)!.type.kind !== "log") {
      add({
        rule: "duplicates-stored",
        severity: d.visibleDuplicatesPerMonth > 1e5 ? "medium" : "low",
        category: "data-quality",
        component: d.id,
        title: `${d.label} stores ~${formatNumber(d.visibleDuplicatesPerMonth)} duplicate records a month`,
        detail: `${d.label} keeps every copy it receives (${d.writes}), so counts and sums downstream are inflated after restarts. ${top ? `Largest origin: ${top.label} (${top.reason}).` : ""}`,
        recommendation: d.advice[0] ?? "Upsert on a business key so repeats do not double count.",
        evidence: { duplicatesPerMonth: Math.round(d.visibleDuplicatesPerMonth), guarantee: d.guarantee },
        fix: fixFor(`set ${d.id}.writes = idempotent (upsert on a key)`),
      });
    }
    if (d.ordering.staleOverwrite) {
      add({
        rule: "ordering-stale-overwrite",
        severity: "high",
        category: "data-quality",
        component: d.id,
        title: `Out-of-order changes can overwrite newer data in ${d.label}`,
        detail: `Per-key order from the change stream is lost at ${d.ordering.reason}. ${d.label} keeps the last write per key, so an older update arriving late replaces a newer one.`,
        recommendation: d.advice.find((a) => a.startsWith("Keep per-key order")) ?? "Keep per-key order up to this store.",
        evidence: { brokenAt: d.ordering.brokenAt ?? "" },
        fix:
          d.ordering.brokenAt && arch.byId.get(d.ordering.brokenAt)!.typeId === "queue.sqs"
            ? { description: `make ${d.ordering.brokenAt} a FIFO queue (per-key order, 5-minute dedupe)`, patches: [{ op: "setParam", component: d.ordering.brokenAt, param: "fifo", value: true }] }
            : undefined,
      });
    }
  }

  findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.id.localeCompare(b.id));
  const score = Math.max(0, 100 - findings.reduce((s, f) => s + WEIGHT[f.severity], 0));
  const counts = (["critical", "high", "medium", "low"] as Severity[]).map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(", ");
  return { findings, score, peak, avg, summary: `Score ${score}/100 — ${counts}` };
}

function pow2(n: number): number {
  return Math.pow(2, Math.ceil(Math.log2(Math.max(1, n))));
}

function uniqueId(arch: ResolvedArchitecture, base: string): string {
  if (!arch.byId.has(base)) return base;
  for (let i = 2; ; i++) if (!arch.byId.has(`${base}${i}`)) return `${base}${i}`;
}

function spofReason(c: ResolvedComponent): { detail: string; recommendation: string; patches?: SpecPatch[] } | undefined {
  const p = c.params;
  if (c.typeId === "stream.kafka" && num(p, "replication", 3) < 2) {
    return { detail: "Replication factor 1: losing one broker loses data and availability.", recommendation: "Use replication 3 with min.insync.replicas=2.", patches: [{ op: "setParam", component: c.id, param: "replication", value: 3 }] };
  }
  if (c.typeId === "storage.postgres" && !bool(p, "multiAz")) {
    return { detail: "Single-AZ primary without a synchronous standby.", recommendation: "Enable a Multi-AZ standby.", patches: [{ op: "setParam", component: c.id, param: "multiAz", value: true }] };
  }
  if (c.typeId === "storage.redis" && num(p, "replicasPerShard", 1) < 1) {
    return { detail: "No replica per shard: a node loss loses its keys.", recommendation: "Add one replica per shard.", patches: [{ op: "setParam", component: c.id, param: "replicasPerShard", value: 1 }] };
  }
  if (c.type.stateful && c.az && c.azs <= 1) {
    return { detail: `Pinned to a single availability zone (${c.az}).`, recommendation: "Spread across at least 2-3 AZs." };
  }
  return undefined;
}

function capacityRecommendation(c: ResolvedComponent, n: NodeAnalysis, headroom: number): string {
  if (n.kind === "log") return `Raise ingest capacity of ${c.label} (${n.limitedBy}); needed ≈ ${formatNumber(n.lambdaIn / headroom)}/s for ${formatPct(headroom)} headroom.`;
  if (n.limitedBy.startsWith("hot")) return "Capacity is limited by a hot key, not instance count: fix the key distribution (salting, two-phase aggregation).";
  if (n.limitedBy.includes("partitions") || n.limitedBy.includes("shards")) return `Parallelism is capped by upstream partitions (${n.limitedBy}): add partitions/shards, then scale ${c.label}.`;
  const knob = capacityKnob(c);
  if (!knob) return "Increase capacity of this component.";
  return `Scale ${knob.key} so peak utilisation stays below ${formatPct(headroom)}.`;
}

/** Proposes the knob value that brings peak utilisation to the headroom target (USL-aware via re-analysis). */
export function scaleFix(arch: ResolvedArchitecture, topo: ReturnType<typeof buildTopology>, c: ResolvedComponent, n: NodeAnalysis, headroom: number): Finding["fix"] {
  if (n.limitedBy.startsWith("hot")) return undefined;
  const patches: SpecPatch[] = [];
  if (c.type.kind === "log") {
    const knob = capacityKnob(c);
    if (!knob) return undefined;
    const cur = num(c.params, knob.key, 1);
    const target = roundKnob(knob, cur * (n.rho / headroom));
    if (target <= cur) return undefined;
    return { description: `set ${c.id}.${knob.key} = ${target}`, patches: [{ op: "setParam", component: c.id, param: knob.key, value: target }] };
  }
  const knob = capacityKnob(c);
  if (!knob) return undefined;
  // Autoscaled components: raise the ceiling instead of the initial count.
  const auto = c.type.model.autoscale?.(c.params);
  const key = auto && c.type.params.some((d) => d.key === "maxReplicas") ? "maxReplicas" : auto && c.type.params.some((d) => d.key === "maxParallelism") ? "maxParallelism" : knob.key;
  const def = c.type.params.find((d) => d.key === key)!;
  const cur = num(c.params, key, num(c.params, knob.key, 1));
  // USL makes scaling sub-linear: overshoot by the contention factor.
  const sigma = num(c.params, "uslSigma", 0);
  const factor = (n.rho / headroom) * (1 + sigma * Math.max(0, cur - 1) * 0.5);
  const target = def.tunable ? roundKnob(def, cur * factor) : Math.ceil(cur * factor);
  if (target <= cur) return undefined;
  patches.push({ op: "setParam", component: c.id, param: key, value: target });
  const up = c.type.partitionedConsumer ? upstreamPartitions(arch, topo, c.id) : {};
  if (up.log && up.partitions !== undefined && target > up.partitions && up.log.type.params.some((d) => d.key === "partitions" || d.key === "shards")) {
    const pk = up.log.type.params.some((d) => d.key === "partitions") ? "partitions" : "shards";
    patches.push({ op: "setParam", component: up.log.id, param: pk, value: pow2(target) });
  }
  return { description: patches.map((x) => (x.op === "setParam" ? `set ${x.component}.${x.param} = ${x.value}` : "")).join(", "), patches };
}
