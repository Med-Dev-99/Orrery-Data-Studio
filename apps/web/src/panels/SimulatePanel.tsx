import { useMemo } from "react";
import { CircleCheck, CircleX, Pause, Play, RotateCcw, SkipForward } from "lucide-react";
import { formatDuration, formatMoney, formatNumber, formatPct, formatSimClock, formatTimeOfDay, type SimResult, type SloResult } from "@preflight/core";
import { PLAY_SPEEDS, useStore } from "../store";
import { Legend, LineChart, type Series } from "../charts/LineChart";
import { Button, Card, CardTitle, cn, Empty, Tip } from "../components/ui";
import { SERIES } from "../ui";
import { humanize } from "../glossary";

/** "d3 06:00" → "Day 3 · 06:00". */
export function dayClock(s: string): string {
  return s.replace(/^d(\d+)\s+/, "Day $1 · ");
}

export function fmtSlo(s: { value: number; unit: string }, cur: string): string {
  if (!Number.isFinite(s.value)) return "∞";
  switch (s.unit) {
    case "seconds":
      return formatDuration(s.value);
    case "time":
      return formatTimeOfDay(s.value);
    case "money":
      return formatMoney(s.value, cur);
    case "ratio":
      return formatPct(s.value, 2);
    default:
      return formatNumber(s.value);
  }
}

function SloCards({ slos, cur }: { slos: SloResult[]; cur: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {slos.map((s) => (
        <Tip key={s.name} content={s.detail}>
          <div className={cn("min-w-40 rounded-[8px] border bg-surface px-3 py-2", s.pass ? "border-border" : "border-bad/40")}>
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
              {s.pass ? <CircleCheck size={13} className="text-ok" /> : <CircleX size={13} className="text-bad" />}
              {humanize(s.name)}
            </div>
            <div className={cn("font-mono text-[16px] font-medium tabular", s.pass ? "text-foreground" : "text-bad")}>{fmtSlo(s, cur)}</div>
            <div className="text-[11px] text-subtle">target {fmtSlo({ value: s.threshold, unit: s.unit }, cur)}</div>
          </div>
        </Tip>
      ))}
    </div>
  );
}

/** Full-width timeline: source traffic (area), worst lag (line), incident markers and the playhead. Drag to scrub. */
function Scrubber({ sim, idx, onScrub }: { sim: SimResult; idx: number; onScrub: (i: number) => void }) {
  const shape = useMemo(() => {
    const n = sim.series.t.length;
    const sources = sim.nodes.filter((x) => x.kind === "source").map((x) => sim.series.nodes[x.id]).filter(Boolean);
    const traffic = sim.series.t.map((_, i) => sources.reduce((a, s) => a + (s.outRate[i] ?? 0), 0));
    const others = sim.nodes.filter((x) => x.kind !== "source").map((x) => sim.series.nodes[x.id]).filter(Boolean);
    const lag = sim.series.t.map((_, i) => Math.max(0, ...others.map((s) => s.lag[i] ?? 0)));
    const tMax = Math.max(1, ...traffic);
    const lMax = Math.max(1, ...lag);
    const x = (i: number) => (i / Math.max(1, n - 1)) * 1000;
    const path = (vals: number[], max: number) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${(44 - (v / max) * 38).toFixed(1)}`).join(" ");
    const t0 = sim.series.t[0];
    const span = sim.series.t[n - 1] - t0 || 1;
    return { traffic: path(traffic, tMax), lag: lMax > 5 ? path(lag, lMax) : "", events: sim.events.map((e) => ({ x: ((e.t - t0) / span) * 1000, sev: e.severity, msg: e.message })), x };
  }, [sim]);
  const n = sim.series.t.length;
  return (
    <div className="relative rounded-[8px] border border-border bg-surface px-2 pt-1.5 pb-1">
      <svg viewBox="0 0 1000 48" preserveAspectRatio="none" className="block h-12 w-full" aria-hidden>
        <path d={`${shape.traffic} L1000,44 L0,44 Z`} fill="color-mix(in srgb, var(--accent) 12%, transparent)" />
        <path d={shape.traffic} fill="none" stroke="var(--accent)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
        {shape.lag && <path d={shape.lag} fill="none" stroke="var(--bad)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />}
        {shape.events.map((e, k) => (
          <rect key={k} x={e.x - 1} y="0" width="2" height="7" fill={e.sev === "critical" ? "var(--bad)" : e.sev === "warning" ? "var(--warn)" : "var(--ok)"}>
            <title>{e.msg}</title>
          </rect>
        ))}
        <line x1={shape.x(idx)} x2={shape.x(idx)} y1="0" y2="46" stroke="var(--foreground)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <input type="range" min={0} max={n - 1} value={idx} onChange={(e) => onScrub(Number(e.target.value))} className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0" aria-label="Replay timeline" />
      <div className="flex justify-between font-mono text-[9.5px] text-subtle">
        <span>
          <span className="text-accent">━</span> source traffic {shape.lag && <><span className="text-bad">━</span> max lag</>} <span className="text-bad">▮</span> incident
        </span>
        <span>{dayClock(formatSimClock(sim.series.t[n - 1]))}</span>
      </div>
    </div>
  );
}

export function SimulatePanel() {
  const sim = useStore((s) => s.sim);
  const arch = useStore((s) => s.arch);
  const selected = useStore((s) => s.selected);
  const playback = useStore((s) => s.playback);
  const playing = useStore((s) => s.playing);
  const running = useStore((s) => s.simRunning);
  const scenario = useStore((s) => s.scenario);
  const speed = useStore((s) => s.playSpeed);
  const st = useStore.getState();
  const cur = arch?.settings.currency ?? "USD";



  const focus = selected && sim?.series.nodes[selected] ? selected : undefined;
  const isServer = focus ? !!arch?.byId.get(focus)?.type.model.host : false;
  const charts = useMemo(() => {
    if (!sim || !arch) return null;
    const t = sim.series.t;
    if (focus) {
      const s = sim.series.nodes[focus];
      return {
        rate: [
          { name: "in", values: s.inRate, color: SERIES[1] },
          { name: "out", values: s.outRate, color: SERIES[2] },
        ] as Series[],
        lag: [{ name: "lag", values: s.lag, color: SERIES[0] }] as Series[],
        util: [{ name: isServer ? "CPU demand / available" : "utilization", values: s.utilization.map((v) => v * 100), color: SERIES[1] }] as Series[],
        t,
      };
    }
    const sloSeries = Object.entries(sim.series.slo).map(([k, v], i) => ({ name: `${k} p${Math.round((arch.slos.find((x) => x.name === k)?.quantile ?? 0.99) * 100)}`, values: v, color: SERIES[i % SERIES.length] }));
    const freshSeries = Object.entries(sim.series.freshness).map(([k, v], i) => ({ name: `${k} staleness`, values: v, color: SERIES[(i + 2) % SERIES.length] }));
    return { rate: [{ name: "cost per hour", values: sim.series.costRate, color: "var(--foreground)" }] as Series[], lag: [...sloSeries, ...freshSeries] as Series[], util: [] as Series[], t };
  }, [sim, arch, focus, isServer]);

  if (!sim || !charts) {
    return (
      <Empty>
        {running ? (
          <>
            <span className="spinner" /> Simulating <b>{humanize(scenario)}</b>…
          </>
        ) : (
          <>
            <span>
              <b className="text-foreground">Run simulation</b> (top right) simulates <b className="text-foreground">{humanize(scenario)}</b> tick by tick: bursty arrivals, autoscaling delay, backpressure, retries, batch windows and incidents.
            </span>
            <span className="text-subtle">The canvas then replays utilization and consumer lag per component; drag the timeline to scrub.</span>
          </>
        )}
      </Empty>
    );
  }
  const idx = playback ?? sim.series.t.length - 1;
  const lagThreshold = !focus ? arch?.slos.find((s) => s.type === "latency") : undefined;
  const server = focus ? sim.nodes.find((n) => n.id === focus)?.server : undefined;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={playing ? "default" : "primary"}
          onClick={() => {
            if (!playing && idx >= sim.series.t.length - 1) useStore.setState({ playback: 0, playing: true });
            else st.setPlaying(!playing);
          }}
        >
          {playing ? <Pause size={13} /> : idx >= sim.series.t.length - 1 ? <RotateCcw size={13} /> : <Play size={13} />} {playing ? "Pause" : idx >= sim.series.t.length - 1 ? "Replay" : "Play"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => st.nextIncident()} disabled={!sim.events.some((e) => e.t > sim.series.t[idx] + 1)}>
          <SkipForward size={13} /> Next incident
        </Button>
        <div className="flex rounded-[6px] border border-border-strong/80 p-0.5" role="group" aria-label="Replay speed">
          {PLAY_SPEEDS.map((sp, k) => (
            <button key={sp} onClick={() => st.setPlaySpeed(sp)} className={cn("h-6 rounded-[4px] px-2 font-mono text-[11px] focus-ring", speed === sp ? "bg-primary text-primary-foreground" : "text-muted hover:text-foreground")}>
              {["1×", "4×", "16×"][k]}
            </button>
          ))}
        </div>
        <span className="ml-1 min-w-28 font-mono text-[13px] font-medium tabular">{dayClock(formatSimClock(sim.series.t[idx]))}</span>
        <span className="ml-auto text-[11.5px] text-muted">
          {formatDuration(sim.horizon)} simulated in {formatDuration(sim.tick)} ticks · dropped <b className={sim.lost.total > 0 ? "text-bad" : "text-foreground"}>{formatNumber(sim.lost.total)}</b> of {formatNumber(sim.produced)} · {formatMoney(sim.monthlyCost, cur)}/month
        </span>
      </div>
      <Scrubber sim={sim} idx={idx} onScrub={(i) => st.setPlayback(i)} />
      <SloCards slos={sim.slos} cur={cur} />
      {server && (
        <div className="flex flex-wrap gap-4 rounded-[8px] border border-border bg-surface px-3 py-2 text-[12px]">
          <span>
            CPU peak <b className={server.cpuPeak > 1 ? "text-bad" : ""}>{formatPct(server.cpuPeak)}</b> of available
          </span>
          <span>
            slowest <b>{formatPct(server.minFactor)}</b> speed
          </span>
          <span>
            memory peak <b className={server.memPeakGb > server.memAvailableGb ? "text-bad" : ""}>{formatNumber(server.memPeakGb)}</b> / {formatNumber(server.memAvailableGb)} GB
          </span>
          <span>
            disk peak <b>{formatNumber(server.diskPeakGb, 0)}</b> / {server.diskGb} GB
          </span>
          <span>
            OOM kills <b className={server.oomKills ? "text-bad" : ""}>{server.oomKills}</b>
          </span>
          <span>
            traffic <b>{formatNumber(server.egressMonthlyBytes / 1e12)}</b> TB/month{server.overageMonthly > 0 ? ` (${formatMoney(server.overageMonthly, cur)} overage)` : ""}
          </span>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-3">
        <Card>
          <CardTitle>{focus ? `${arch?.byId.get(focus)?.label}: throughput` : "Cost rate"}</CardTitle>
          <LineChart t={charts.t} series={charts.rate} cursor={idx} onScrub={(i) => st.setPlayback(i)} yFormat={(v) => (focus ? formatNumber(v) : formatMoney(v, cur))} />
          <Legend series={charts.rate} />
        </Card>
        <Card>
          <CardTitle>{focus ? "Consumer lag" : "SLOs over time"}</CardTitle>
          <LineChart t={charts.t} series={charts.lag} cursor={idx} onScrub={(i) => st.setPlayback(i)} yFormat={formatDuration} threshold={lagThreshold ? { value: lagThreshold.threshold, label: `SLO ${formatDuration(lagThreshold.threshold)}` } : undefined} />
          <Legend series={charts.lag} />
        </Card>
        <Card>
          {focus ? (
            <>
              <CardTitle>{isServer ? "CPU demand (% of available)" : "Utilization (%)"}</CardTitle>
              <LineChart t={charts.t} series={charts.util} cursor={idx} onScrub={(i) => st.setPlayback(i)} yFormat={(v) => `${Math.round(v)}%`} threshold={{ value: (arch?.settings.headroom ?? 0.8) * 100, label: "headroom" }} />
            </>
          ) : (
            <>
              <CardTitle>Event log</CardTitle>
              <div className="grid max-h-[180px] gap-0.5 overflow-y-auto pr-1 text-[11.5px]">
                {sim.events.length === 0 && <div className="text-muted">No incidents. Try a harder scenario from the Scenario menu.</div>}
                {sim.events.map((e, i) => (
                  <button key={i} className="grid grid-cols-[92px_1fr] gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-2" onClick={() => st.setPlayback(sim.series.t.findIndex((t) => t >= e.t))}>
                    <time className="font-mono text-subtle tabular">{dayClock(formatSimClock(e.t))}</time>
                    <span className={e.severity === "critical" ? "text-bad" : e.severity === "warning" ? "text-warn" : "text-muted"}>{e.message}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>
      {!focus && <div className="text-[11.5px] text-subtle">Select a component or server on the canvas to chart its throughput, lag and utilization.</div>}
    </div>
  );
}
