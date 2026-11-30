import { Grid3x3, Play, RotateCcw } from "lucide-react";
import { formatDuration, formatMoney, formatPct } from "@preflight/core";
import { useStore, type MatrixRow } from "../store";
import { humanize } from "../glossary";
import { FlapCells, flapWidth, FLAP_TONE, useFlap } from "../components/SplitFlap";
import { Button, cn } from "../components/ui";

const COLS = { slos: 5, util: 6, lag: 7, lost: 7, cost: 7, status: 9 };
const STATUS_TONE = { PASS: FLAP_TONE.pass, "SLO MISS": FLAP_TONE.miss, "DATA LOSS": FLAP_TONE.loss } as const;

const big = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : `${Math.round(n)}`);

function Cell({ value, width, tone }: { value: string; width: number; tone?: string }) {
  const shown = useFlap(value.toUpperCase());
  return <FlapCells value={shown} width={width} tone={tone} size="sm" />;
}

function BoardRow({ name, description, row, pending, cur, onOpen }: { name: string; description?: string; row?: MatrixRow; pending: boolean; cur: string; onOpen: () => void }) {
  const blank = (w: number) => (pending ? "·".repeat(Math.min(3, w)) : "");
  return (
    <button
      onClick={onOpen}
      disabled={!row}
      className="group grid w-full grid-cols-[minmax(160px,1fr)_auto_auto_auto_auto_auto_auto] items-center gap-3 border-b border-white/[0.06] px-3.5 py-1.5 text-left transition-colors enabled:hover:bg-white/[0.04] focus-ring"
      title={row ? "Replay this scenario on the canvas" : undefined}
    >
      <span className="grid min-w-0">
        <span className="truncate text-[13px] font-medium text-[#e9e6dd] group-enabled:group-hover:text-white">{humanize(name)}</span>
        <span className="truncate text-[11px] text-white/45">{description ?? (name === "baseline" ? "Each source's own traffic profile" : "")}</span>
      </span>
      <Cell value={row ? `${row.passed}/${row.total}` : blank(COLS.slos)} width={COLS.slos} />
      <Cell value={row ? formatPct(row.peakUtil) : blank(COLS.util)} width={COLS.util} tone={row && row.peakUtil >= 1 ? FLAP_TONE.loss : row && row.peakUtil >= 0.8 ? FLAP_TONE.miss : undefined} />
      <Cell value={row ? formatDuration(row.worstLag).replace(/^0s$/, "0") : blank(COLS.lag)} width={COLS.lag} tone={row && row.worstLag > 60 ? FLAP_TONE.loss : undefined} />
      <Cell value={row ? big(row.lost) : blank(COLS.lost)} width={COLS.lost} tone={row && row.lost > 0 ? FLAP_TONE.loss : undefined} />
      <Cell value={row ? formatMoney(row.cost, cur) : blank(COLS.cost)} width={COLS.cost} />
      <Cell value={row ? row.status : pending ? "RUNNING" : ""} width={COLS.status} tone={row ? STATUS_TONE[row.status] : FLAP_TONE.dim} />
    </button>
  );
}

/** Every scenario of the design through the simulator, on a split-flap board. Click a row to replay it. */
export function MatrixPanel() {
  const arch = useStore((s) => s.arch);
  const matrix = useStore((s) => s.matrix);
  const st = useStore.getState();
  if (!arch) return null;
  const scenarios = [...arch.scenarios.values()].filter((s) => s.name !== "growth");
  const cur = arch.settings.currency;
  const running = !!matrix?.running;
  const done = matrix && !matrix.running;
  const worst = done ? (matrix.rows.find((r) => r.status === "DATA LOSS") ?? matrix.rows.find((r) => r.status === "SLO MISS")) : undefined;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={done ? "default" : "accent"} onClick={() => void st.runMatrix()} disabled={running}>
          {running ? <span className="spinner" /> : done ? <RotateCcw size={13} /> : <Play size={13} fill="currentColor" />}
          {running ? `Simulating ${matrix!.progress[0] + 1} of ${matrix!.progress[1]}…` : done ? "Run again" : `Run all ${scenarios.length} scenarios`}
        </Button>
        <span className="text-[12px] text-muted">
          {done
            ? worst
              ? `Worst case: ${humanize(worst.scenario)} (${worst.status.toLowerCase()}). Click a row to replay it on the canvas.`
              : "Every scenario passes every SLO. Click a row to replay it."
            : "One simulator run per scenario, same seed as Run simulation. Rows fill in as they finish."}
        </span>
      </div>
      <div className="overflow-x-auto rounded-[10px] border border-[#2a2927] bg-[#111110] text-[#e9e6dd]">
        <div className="min-w-[860px]">
          <div className="grid grid-cols-[minmax(160px,1fr)_auto_auto_auto_auto_auto_auto] gap-3 border-b border-white/[0.08] px-3.5 py-2 font-mono text-[9.5px] tracking-[0.12em] text-white/40">
            <span className="flex items-center gap-1.5">
              <Grid3x3 size={11} /> SCENARIO
            </span>
            <span style={{ width: flapWidth(COLS.slos, "sm") }}>SLOS</span>
            <span style={{ width: flapWidth(COLS.util, "sm") }}>PEAK UTIL</span>
            <span style={{ width: flapWidth(COLS.lag, "sm") }}>MAX LAG</span>
            <span style={{ width: flapWidth(COLS.lost, "sm") }}>DROPPED</span>
            <span style={{ width: flapWidth(COLS.cost, "sm") }}>COST/MO</span>
            <span style={{ width: flapWidth(COLS.status, "sm") }}>STATUS</span>
          </div>
          {scenarios.map((sc, k) => {
            const row = matrix?.rows.find((r) => r.scenario === sc.name);
            return <BoardRow key={sc.name} name={sc.name} description={sc.description} row={row} pending={running && !row && k === matrix!.rows.length} cur={cur} onOpen={() => st.openMatrixRow(sc.name)} />;
          })}
          <div className={cn("px-3.5 py-2 font-mono text-[10px] text-white/45")}>
            <span style={{ color: FLAP_TONE.pass }}>PASS</span> every SLO met · <span style={{ color: FLAP_TONE.miss }}>SLO MISS</span> latency, freshness or deadline missed · <span style={{ color: FLAP_TONE.loss }}>DATA LOSS</span> records dropped
          </div>
        </div>
      </div>
    </div>
  );
}
