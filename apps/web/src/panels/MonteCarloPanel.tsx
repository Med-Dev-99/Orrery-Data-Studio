import { useState } from "react";
import { Shuffle } from "lucide-react";
import { formatMoney, formatPct, Histogram } from "@preflight/core";
import { useStore } from "../store";
import { SERIES } from "../ui";
import { humanize } from "../glossary";
import { RangeBars } from "../charts/RangeBars";
import { LineChart } from "../charts/LineChart";
import { fmtSlo } from "./SimulatePanel";
import { Button, Card, CardTitle, cn, Empty, Input, Meter } from "../components/ui";

export function MonteCarloPanel() {
  const mc = useStore((s) => s.mc);
  const running = useStore((s) => s.mcRunning);
  const progress = useStore((s) => s.mcProgress);
  const arch = useStore((s) => s.arch);
  const scenario = useStore((s) => s.scenario);
  const [runs, setRuns] = useState(30);
  const cur = arch?.settings.currency ?? "USD";
  const st = useStore.getState();
  const header = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-[12px] text-muted">
        Runs <Input type="number" min={5} max={300} value={runs} onChange={(e) => setRuns(Number(e.target.value))} className="w-20" />
      </label>
      <Button variant="primary" disabled={running || !arch} onClick={() => st.runMonteCarlo(runs)}>
        {running ? (
          <>
            <span className="spinner" /> {progress?.[0]}/{progress?.[1]}
          </>
        ) : (
          <>
            <Shuffle size={14} /> Run {runs} × {humanize(scenario)}
          </>
        )}
      </Button>
      <span className="text-[11.5px] text-muted">Each run samples uncertain parameters from their priors, plus traffic noise and failures.</span>
    </div>
  );
  if (!mc)
    return (
      <div>
        {header}
        <Empty>Distributions instead of point estimates: P10–P90 cost, SLO pass probability and P(data loss).</Empty>
      </div>
    );
  const lat = Object.entries(mc.latency)[0];
  const h = lat ? Histogram.fromJSON(lat[1]) : undefined;
  const cdf = h ? h.cdf(100).filter(([, q]) => q <= 0.99) : [];
  const costRows = Object.entries(mc.costByComponent)
    .filter(([, s]) => s.p90 > 0.5)
    .sort((a, b) => b[1].p50 - a[1].p50)
    .slice(0, 8)
    .map(([id, s]) => ({ label: arch?.byId.get(id)?.label ?? id, p10: s.p10, p50: s.p50, p90: s.p90 }));
  return (
    <div>
      {header}
      <div className="grid gap-3 lg:grid-cols-3">
        <Card>
          <CardTitle>
            Monthly cost {formatMoney(mc.monthlyCost.p50, cur)}{" "}
            <span className="font-normal text-muted">
              (P10–P90: {formatMoney(mc.monthlyCost.p10, cur)}–{formatMoney(mc.monthlyCost.p90, cur)})
            </span>
          </CardTitle>
          <RangeBars rows={costRows} format={(v) => formatMoney(v, cur)} />
        </Card>
        <Card>
          <CardTitle right={<span className={cn("text-[12px] font-semibold", mc.loss.probability > 0 ? "text-bad" : "text-ok")}>P(data loss) {formatPct(mc.loss.probability)}</span>}>SLO pass probability</CardTitle>
          <div className="grid gap-2.5">
            {mc.slos.map((s) => (
              <div key={s.name} className="grid gap-1">
                <div className="flex justify-between gap-2 text-[12px]">
                  <span>{humanize(s.name)}</span>
                  <b className={cn("tabular", s.passRate >= 0.95 ? "text-ok" : s.passRate >= 0.8 ? "text-warn" : "text-bad")}>
                    {formatPct(s.passRate)}{" "}
                    <span className="font-normal text-subtle">
                      CI {formatPct(s.passCi[0])}–{formatPct(s.passCi[1])}
                    </span>
                  </b>
                </div>
                <Meter value={s.passRate} tone={s.passRate >= 0.95 ? "ok" : s.passRate >= 0.8 ? "warn" : "bad"} height={5} />
                <div className="text-[11px] text-subtle">
                  p50 {fmtSlo({ value: s.value.p50, unit: s.unit }, cur)} · p90 {fmtSlo({ value: s.value.p90, unit: s.unit }, cur)} · target {fmtSlo({ value: s.threshold, unit: s.unit }, cur)}
                </div>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardTitle>{lat ? `Latency CDF: ${lat[0]} (all runs)` : "Latency"}</CardTitle>
          {h && cdf.length > 1 ? (
            <LineChart t={cdf.map(([, q]) => q)} series={[{ name: "latency", values: cdf.map(([v]) => v), color: SERIES[1] }]} xFormat={(q) => `p${Math.round(q * 100)}`} yFormat={(v) => (v >= 1 ? `${v.toFixed(v >= 10 ? 0 : 1)}s` : `${Math.round(v * 1000)}ms`)} />
          ) : (
            <div className="text-[12px] text-muted">No latency SLO in this spec.</div>
          )}
          <div className="mt-1 text-[11px] text-subtle">
            {mc.runs} runs · {mc.uncertainParameters.length} uncertain inputs · {mc.durationMs} ms
          </div>
        </Card>
      </div>
    </div>
  );
}
