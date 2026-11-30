import { useMemo } from "react";
import { Pause, Play, RotateCcw, ScanSearch, SkipForward, X } from "lucide-react";
import { formatDuration, formatMoney, formatSimClock, type SimResult } from "@preflight/core";
import { matrixRow, useStore } from "../store";
import { humanize } from "../glossary";
import { cn } from "../components/ui";

type Live = { label: string; tone: "ok" | "warn" | "bad" };

/** Time windows where a component was dropping data (data_loss event until it recovered). */
function lossWindows(sim: SimResult): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const e of sim.events) {
    if (e.kind !== "data_loss") continue;
    const end = sim.events.find((x) => x.t > e.t && x.component === e.component && x.kind === "recovered")?.t ?? Infinity;
    out.push([e.t, end]);
  }
  return out;
}

function liveStatus(sim: SimResult, i: number, windows: Array<[number, number]>): Live {
  const t = sim.series.t[i] ?? 0;
  const nodes = Object.values(sim.series.nodes);
  if (nodes.some((n) => n.health[i] === "failed")) return { label: "DOWN", tone: "bad" };
  if (windows.some(([a, b]) => t >= a && t < b)) return { label: "DATA LOSS", tone: "bad" };
  if (nodes.some((n) => n.health[i] === "saturated")) return { label: "SATURATED", tone: "bad" };
  if (nodes.some((n) => (n.lag[i] ?? 0) > 60)) return { label: "BACKLOG", tone: "warn" };
  if (nodes.some((n) => n.health[i] === "warning")) return { label: "NEAR CAPACITY", tone: "warn" };
  return { label: "NOMINAL", tone: "ok" };
}

const TONE = { ok: "text-ok border-ok/40 bg-ok/10", warn: "text-warn border-warn/40 bg-warn/10", bad: "text-bad border-bad/40 bg-bad/10" };

const dayClock = (s: string) => s.replace(/^d(\d+)\s+/, "Day $1 · ");

/** Floating instrument over the canvas while a simulation is loaded: live clock and status, then the verdict. */
export function ReplayHud() {
  const sim = useStore((s) => s.sim);
  const playback = useStore((s) => s.playback);
  const playing = useStore((s) => s.playing);
  const scenario = useStore((s) => s.scenario);
  const arch = useStore((s) => s.arch);
  const st = useStore.getState();
  const windows = useMemo(() => (sim ? lossWindows(sim) : []), [sim]);
  const verdict = useMemo(() => (sim ? matrixRow(scenario, undefined, sim) : undefined), [sim, scenario]);
  if (!sim || !verdict || playback === null) return null;
  const n = sim.series.t.length;
  const i = Math.min(playback, n - 1);
  const atEnd = i >= n - 1 && !playing;
  const cur = arch?.settings.currency ?? "USD";
  if (atEnd) {
    const tone = verdict.status === "PASS" ? "ok" : verdict.status === "SLO MISS" ? "warn" : "bad";
    return (
      <div className="animate-fade-up absolute top-14 left-1/2 z-20 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-3 rounded-[10px] border border-border bg-surface/95 py-2 pr-2 pl-3 shadow-pop backdrop-blur" role="status">
        <span className={cn("shrink-0 rounded-[4px] border px-2 py-0.5 font-mono text-[11px] font-semibold tracking-[0.08em] whitespace-nowrap", TONE[tone])}>{verdict.status}</span>
        <div className="min-w-0 text-[12px] leading-tight">
          <div className="truncate font-medium">{humanize(scenario)} · simulated {formatDuration(sim.horizon)}</div>
          <div className="truncate font-mono text-[11px] text-muted tabular">
            {verdict.passed}/{verdict.total} SLOs · {verdict.lost > 0 ? `${(verdict.lost / 1e6).toFixed(1)}M dropped` : "nothing dropped"} · max lag {formatDuration(verdict.worstLag)}
            {verdict.worstLagAt ? ` (${verdict.worstLagAt})` : ""} · {formatMoney(verdict.cost, cur)}/mo
          </div>
        </div>
        <button className="flex h-7 items-center gap-1.5 rounded-[6px] border border-border-strong/80 px-2.5 text-[12px] font-medium hover:bg-surface-2 focus-ring" onClick={() => useStore.setState({ playback: 0, playing: true })}>
          <RotateCcw size={13} /> Replay
        </button>
        <button className="flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12px] text-muted hover:bg-surface-2 hover:text-foreground focus-ring" onClick={() => st.setTab("review")}>
          <ScanSearch size={13} /> Review
        </button>
        <button className="flex size-7 items-center justify-center rounded-[6px] text-subtle hover:bg-surface-2 hover:text-foreground focus-ring" onClick={() => useStore.setState({ playback: null })} aria-label="Close replay">
          <X size={14} />
        </button>
      </div>
    );
  }
  const live = liveStatus(sim, i, windows);
  return (
    <div className="absolute top-14 left-1/2 z-20 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-3 rounded-[10px] border border-border bg-surface/95 py-1.5 pr-1.5 pl-3 shadow-pop backdrop-blur" role="status" aria-live="off">
      <span className="flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.1em] text-bad uppercase">
        <span className={cn("size-2 rounded-full bg-bad", playing && "animate-pulse")} /> Replay
      </span>
      <span className="font-mono text-[17px] font-medium whitespace-nowrap tabular">{dayClock(formatSimClock(sim.series.t[i]))}</span>
      <span className="hidden truncate text-[12px] whitespace-nowrap text-muted sm:inline">{humanize(scenario)}</span>
      <span className={cn("rounded-[4px] border px-1.5 py-px font-mono text-[10.5px] font-semibold tracking-[0.08em]", TONE[live.tone])}>{live.label}</span>
      <span className="mx-0.5 h-5 w-px bg-border" />
      <button className="flex size-7 items-center justify-center rounded-[6px] hover:bg-surface-2 focus-ring" onClick={() => st.setPlaying(!playing)} aria-label={playing ? "Pause" : "Play"}>
        {playing ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <button className="flex size-7 items-center justify-center rounded-[6px] hover:bg-surface-2 focus-ring" onClick={() => st.nextIncident()} aria-label="Next incident" title="Jump to the next incident">
        <SkipForward size={14} />
      </button>
    </div>
  );
}
