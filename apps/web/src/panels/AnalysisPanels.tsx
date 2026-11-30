import { useMemo, useState } from "react";
import { CircleCheck, CircleX, FileDown, SlidersHorizontal, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { article30Register, dsarPlan, formatDuration, formatMoney, formatPct, lineage, runway, stringifyArchitecture, type FindingCategory } from "@preflight/core";
import { useStore } from "../store";
import { download, SERIES } from "../ui";
import { LineChart } from "../charts/LineChart";
import { Badge, Button, Card, CardTitle, cn, Empty, SEVERITY_TONE, Table } from "../components/ui";

const CATEGORY_FILTERS: Array<FindingCategory | "all"> = ["all", "reliability", "performance", "cost", "governance", "data-quality", "operability"];

export function ReviewPanel() {
  const analysis = useStore((s) => s.analysis);
  const [cat, setCat] = useState<FindingCategory | "all">("all");
  const st = useStore.getState();
  if (!analysis) return <Empty>The design has errors, so there is nothing to review yet. See the YAML tab for details.</Empty>;
  const r = analysis.review;
  const findings = r.findings.filter((f) => cat === "all" || f.category === cat);
  const fixable = r.findings.filter((f) => f.fix);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("font-mono text-[15px] font-medium tabular", r.score >= 80 ? "text-ok" : r.score >= 50 ? "text-warn" : "text-bad")}>Score {r.score}/100</span>
        <span className="text-[12px] text-muted">{r.summary.replace(/^Score \d+\/100 — /, "")}</span>
        <div className="flex flex-wrap gap-1">
          {CATEGORY_FILTERS.map((c) => {
            const n = c === "all" ? r.findings.length : r.findings.filter((f) => f.category === c).length;
            if (c !== "all" && n === 0) return null;
            return (
              <button key={c} onClick={() => setCat(c)} className={cn("h-6 rounded-[4px] border px-2 text-[11px] font-medium capitalize", cat === c ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted hover:bg-surface-2")}>
                {c} {n}
              </button>
            );
          })}
        </div>
        {fixable.length > 0 && (
          <Button
            size="sm"
            variant="primary"
            className="ml-auto"
            onClick={() => {
              st.applyPatches(fixable.flatMap((f) => f.fix!.patches));
              toast.success(`Applied ${fixable.length} fixes`, { description: "Review the changes on the canvas; undo with Ctrl+Z." });
            }}
          >
            <Wand2 size={13} /> Apply all {fixable.length} fixes
          </Button>
        )}
      </div>
      {findings.length === 0 && <Empty>No findings. The design passes every review rule.</Empty>}
      <div className="grid gap-1.5">
        {findings.map((f) => (
          <div key={f.id} className="grid grid-cols-[auto_1fr_auto] items-start gap-3 rounded-[8px] border border-border bg-surface px-3 py-2.5">
            <Badge tone={SEVERITY_TONE[f.severity]} className="mt-0.5 w-16 justify-center capitalize">
              {f.severity}
            </Badge>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold">
                {f.title} <span className="font-normal text-subtle">· {f.category}</span>
              </div>
              <div className="mt-0.5 text-[12px] leading-snug text-muted">{f.detail}</div>
              <div className="mt-1 text-[12px] leading-snug text-foreground">→ {f.recommendation}</div>
            </div>
            <div className="flex gap-1">
              {f.component && (
                <Button size="sm" variant="ghost" onClick={() => st.select(f.component)}>
                  Show
                </Button>
              )}
              {f.fix && (
                <Button
                  size="sm"
                  variant="soft"
                  title={f.fix.description}
                  onClick={() => {
                    st.applyPatches(f.fix!.patches);
                    toast.success("Fix applied", { description: f.fix!.description });
                  }}
                >
                  Fix
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OptimizePanel() {
  const opt = useStore((s) => s.opt);
  const running = useStore((s) => s.optRunning);
  const arch = useStore((s) => s.arch);
  const [headroom, setHeadroom] = useState(0.8);
  const st = useStore.getState();
  const cur = arch?.settings.currency ?? "USD";
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[12px]">
          Headroom target
          <input type="range" min={0.5} max={0.9} step={0.05} value={headroom} onChange={(e) => setHeadroom(Number(e.target.value))} className="accent-[var(--accent)]" />
          <b className="tabular">{formatPct(headroom)}</b>
        </label>
        <Button variant="primary" disabled={running || !arch} onClick={() => st.runOptimize(headroom)}>
          {running ? <span className="spinner" /> : <SlidersHorizontal size={14} />} Find the cheapest configuration
        </Button>
        <span className="text-[11.5px] text-muted">Searches every tunable parameter (server plans included), keeps peak utilization under the target and every SLO passing, then verifies with Monte Carlo.</span>
      </div>
      {opt && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card>
            <CardTitle>
              <span className={opt.feasible ? "text-ok" : "text-bad"}>{opt.feasible ? "Feasible" : "Infeasible"}</span> · {opt.evaluations} configurations evaluated
            </CardTitle>
            <div className="mb-2 text-[15px]">
              {formatMoney(opt.before.cost, cur)} → <b className={opt.after.cost <= opt.before.cost ? "text-ok" : "text-warn"}>{formatMoney(opt.after.cost, cur)}</b>/month · peak {formatPct(opt.before.maxRho)} → {formatPct(opt.after.maxRho)}
            </div>
            <Table head={["Component", "Parameter", "From", "To"]}>
              {opt.changes.map((c) => (
                <tr key={c.component + c.param}>
                  <td>{c.component}</td>
                  <td className="font-mono text-[11.5px]">{c.param}</td>
                  <td className="text-muted">{String(c.from)}</td>
                  <td className="font-semibold">{String(c.to)}</td>
                </tr>
              ))}
            </Table>
            {opt.changes.length > 0 && (
              <Button
                variant="primary"
                size="sm"
                className="mt-2"
                onClick={() => {
                  st.loadSpec({ ...opt.spec, layout: st.spec.layout });
                  toast.success("Applied", { description: "Undo with Ctrl+Z if you change your mind." });
                }}
              >
                Apply these changes
              </Button>
            )}
            {opt.notes.map((n, i) => (
              <div key={i} className="mt-1.5 text-[11.5px] text-muted">
                {n}
              </div>
            ))}
          </Card>
          <Card>
            <CardTitle>Monte Carlo verification</CardTitle>
            {opt.verification ? (
              <>
                {Object.entries(opt.verification.sloPassRates).map(([k, v]) => (
                  <div key={k} className="flex justify-between text-[12px]">
                    <span>{k}</span>
                    <b className={v >= 0.95 ? "text-ok" : v >= 0.8 ? "text-warn" : "text-bad"}>{formatPct(v)}</b>
                  </div>
                ))}
                <div className="mt-1.5 text-[11.5px] text-muted">
                  Cost p50 {formatMoney(opt.verification.monthlyCostP50, cur)}, p90 {formatMoney(opt.verification.monthlyCostP90, cur)} ({opt.verification.runs} runs)
                </div>
              </>
            ) : (
              <div className="text-[12px] text-muted">Not verified (infeasible).</div>
            )}
            <div className="mt-3 mb-1 text-[11.5px] font-semibold">Pareto front (cost vs peak utilisation)</div>
            <div className="flex flex-wrap gap-x-3 text-[11.5px] text-muted">
              {opt.pareto.slice(0, 6).map((p, i) => (
                <span key={i}>
                  {formatMoney(p.cost, cur)} @ {formatPct(p.maxRho)}
                </span>
              ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

export function RunwayPanel() {
  const arch = useStore((s) => s.arch);
  const scenario = useStore((s) => s.scenario);
  const [growth, setGrowth] = useState(0.05);
  const r = useMemo(() => (arch ? runway(arch, { scenario, growth, months: 36 }) : undefined), [arch, scenario, growth]);
  if (!arch || !r) return <Empty>The design has errors. See the YAML tab for details.</Empty>;
  const cur = arch.settings.currency;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[12px]">
          Monthly growth <input type="range" min={0} max={0.3} step={0.01} value={growth} onChange={(e) => setGrowth(Number(e.target.value))} className="accent-[var(--primary)]" /> <b className="tabular">{formatPct(growth)}</b>
        </label>
        <span className="text-[12px]">{r.summary}</span>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardTitle>Peak utilization by month</CardTitle>
          <LineChart t={r.points.map((p) => p.month)} series={[{ name: "peak utilisation", values: r.points.map((p) => p.maxRho * 100), color: SERIES[0] }]} xFormat={(m) => `m${m}`} yFormat={(v) => `${Math.round(v)}%`} threshold={{ value: 100, label: "full" }} />
        </Card>
        <Card>
          <CardTitle>Monthly cost</CardTitle>
          <LineChart t={r.points.map((p) => p.month)} series={[{ name: "cost", values: r.points.map((p) => p.monthlyCost), color: "var(--foreground)" }]} xFormat={(m) => `m${m}`} yFormat={(v) => formatMoney(v, cur)} threshold={arch.slos.find((s) => s.type === "cost") ? { value: arch.slos.find((s) => s.type === "cost")!.threshold, label: "budget" } : undefined} />
        </Card>
      </div>
    </div>
  );
}

export function GovernancePanel() {
  const arch = useStore((s) => s.arch);
  const data = useMemo(() => {
    if (!arch) return undefined;
    const lin = lineage(arch);
    return { lin, plans: dsarPlan(arch, lin) };
  }, [arch]);
  if (!arch || !data) return <Empty>The design has errors. See the YAML tab for details.</Empty>;
  const rows = [...data.lin.values()].filter((e) => e.piiOrigins.length || e.maskedOrigins.length);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card>
        <CardTitle>Personal data lineage</CardTitle>
        {rows.length === 0 ? (
          <div className="text-[12px] text-muted">No source is classified pii/sensitive. Set data.classification on sources.</div>
        ) : (
          <Table head={["Component", "Class", "Unmasked PII from", "Location"]}>
            {rows.map((e) => (
              <tr key={e.id}>
                <td>{e.label}</td>
                <td className={e.piiOrigins.length ? "text-warn" : "text-ok"}>{e.classification}</td>
                <td className="text-muted">{e.piiOrigins.join(", ") || "–"}</td>
                <td>
                  {e.region}
                  {e.external ? " (external)" : ""}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card>
        <CardTitle
          right={
            <Button size="sm" onClick={() => download(`${arch.name}-art30.md`, article30Register(arch, data.lin), "text/markdown")}>
              <FileDown size={13} /> Art. 30 register
            </Button>
          }
        >
          Right to erasure (Art. 17)
        </CardTitle>
        <div className="grid gap-2">
          {data.plans.map((p) => (
            <div key={p.origin}>
              <div className="flex items-start gap-1.5 text-[12px]">
                {p.compliant ? <CircleCheck size={14} className="mt-px shrink-0 text-ok" /> : <CircleX size={14} className="mt-px shrink-0 text-bad" />}
                {p.summary}
              </div>
              {p.steps.map((s) => (
                <div key={s.component} className="pl-5 text-[11.5px] text-muted">
                  {s.component}: {s.method} ({formatDuration(s.timeToErase)})
                </div>
              ))}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

export function YamlPanel() {
  const yamlText = useStore((s) => s.yamlText);
  const issues = useStore((s) => s.yamlIssues);
  const arch = useStore((s) => s.arch);
  const archIssues = useStore((s) => s.issues);
  const spec = useStore((s) => s.spec);
  const st = useStore.getState();
  const all = [...issues, ...archIssues.filter((i) => i.severity !== "info")];
  const valid = arch && !issues.some((i) => i.severity === "error");
  return (
    <div className="grid h-full min-h-[260px] grid-cols-[1fr_320px] gap-3">
      <textarea
        className="h-full min-h-[250px] w-full resize-none rounded-lg border border-border bg-input p-3 font-mono text-[12px] leading-relaxed text-foreground focus-ring"
        spellCheck={false}
        value={yamlText}
        onChange={(e) => st.setYamlText(e.target.value)}
        aria-label="Spec YAML"
      />
      <div className="min-h-0 overflow-y-auto">
        <div className="mb-2 flex items-center gap-2">
          <Button size="sm" onClick={() => download(`${spec.name}.yaml`, stringifyArchitecture(spec), "text/yaml")}>
            <FileDown size={13} /> Download
          </Button>
          <Badge tone={valid ? "ok" : "bad"}>{valid ? "Valid" : "Invalid"}</Badge>
        </div>
        {all.length === 0 && <div className="text-[12px] text-muted">The canvas and this YAML stay in sync. Edits apply as soon as the YAML is valid.</div>}
        {all.slice(0, 40).map((i, k) => (
          <div key={k} className="border-b border-border py-1.5 text-[11.5px]">
            <b className={i.severity === "error" ? "text-bad" : "text-warn"}>{i.severity}</b> <code className="text-muted">{i.path}</code> {i.message}
          </div>
        ))}
      </div>
    </div>
  );
}
