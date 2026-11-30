import { useEffect, useState } from "react";
import facts from "./facts.json";
import { useInView } from "./anim";
import { FlapCells as Cells, flapWidth, FLAP_TONE, useFlap } from "../components/SplitFlap";
import { Link } from "../router";

const COLS = { scenario: 18, goals: 5, lag: 7, status: 9 };
const STATUS_TONE = { PASS: FLAP_TONE.pass, "SLO MISS": FLAP_TONE.miss, "DATA LOSS": FLAP_TONE.loss } as const;

function Row({ dep, active, offset }: { dep: (typeof facts.departures)[number]; active: boolean; offset: number }) {
  const [k, setK] = useState(0);
  useEffect(() => {
    if (!active || dep.rows.length < 2) return;
    let iv: ReturnType<typeof setInterval> | undefined;
    // Stagger rows so the board flips in a wave, not all at once.
    const start = setTimeout(() => {
      setK((v) => (v + 1) % dep.rows.length);
      iv = setInterval(() => setK((v) => (v + 1) % dep.rows.length), 4200);
    }, 1800 + offset * 380);
    return () => {
      clearTimeout(start);
      if (iv) clearInterval(iv);
    };
  }, [active, dep.rows.length, offset]);
  const r = dep.rows[k];
  const scenario = useFlap(r.scenario.slice(0, COLS.scenario), active);
  const goals = useFlap(`${r.passed}/${r.total}`, active);
  const lag = useFlap(r.worstLag.replace(/s$/, "S").toUpperCase(), active);
  const status = useFlap(r.status, active);
  return (
    <Link
      href={`/studio?template=${dep.id}`}
      className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-white/[0.06] px-4 py-2.5 transition-colors hover:bg-white/[0.03] focus-ring md:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto]"
      aria-label={`${dep.title}: ${r.scenario.toLowerCase()}, ${r.passed} of ${r.total} SLOs, max lag ${r.worstLag}, ${r.status.toLowerCase()}. Open in the studio.`}
    >
      <span className="grid min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded-[3px] border border-white/15 px-1 font-mono text-[9.5px] tracking-[0.08em] text-[#f2c14e] uppercase">{dep.tag}</span>
          <span className="truncate text-[13.5px] font-medium text-[#e9e6dd] group-hover:text-white">{dep.title}</span>
        </span>
        <span className="truncate font-mono text-[10.5px] tracking-[0.06em] text-white/45 md:hidden">{r.scenario}</span>
      </span>
      <span className="hidden md:block">
        <Cells value={scenario} width={COLS.scenario} tone="#e9e6dd" />
      </span>
      <span className="hidden md:block">
        <Cells value={goals} width={COLS.goals} tone="#e9e6dd" />
      </span>
      <span className="hidden md:block">
        <Cells value={lag} width={COLS.lag} tone="#e9e6dd" />
      </span>
      <Cells value={status} width={COLS.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE]} />
    </Link>
  );
}

/** Split-flap results board: every reference architecture through each of its scenarios, by the simulator. */
export function Departures() {
  const [ref, inView] = useInView<HTMLDivElement>({ rootMargin: "0px 0px -10% 0px" });
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!inView) return;
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, [inView]);
  return (
    <div ref={ref} className="overflow-hidden rounded-[14px] border border-[#2a2927] bg-[#111110] text-[#e9e6dd] shadow-[0_30px_60px_-30px_rgb(0_0_0/0.6)]">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-white/[0.08] px-4 py-3">
        <span className="font-mono text-[13px] font-semibold tracking-[0.18em] text-[#f2c14e]">SCENARIO RESULTS</span>
        <span className="font-mono text-[11px] tracking-[0.08em] text-white/45">EVERY REFERENCE ARCHITECTURE × EVERY SCENARIO · SIMULATED</span>
        <span className="ml-auto font-mono text-[13px] text-white/70 tabular">{now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
      </div>
      <div className="hidden grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-3 border-b border-white/[0.08] px-4 py-2 font-mono text-[10px] tracking-[0.12em] text-white/40 md:grid">
        <span>ARCHITECTURE</span>
        <span style={{ width: flapWidth(COLS.scenario) }}>SCENARIO</span>
        <span style={{ width: flapWidth(COLS.goals) }}>SLOS</span>
        <span style={{ width: flapWidth(COLS.lag) }}>MAX LAG</span>
        <span style={{ width: flapWidth(COLS.status) }}>STATUS</span>
      </div>
      {facts.departures.map((d, i) => (
        <Row key={d.id} dep={d} active={inView} offset={i} />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 font-mono text-[10.5px] text-white/45">
        <span>
          <span style={{ color: STATUS_TONE.PASS }}>PASS</span> every SLO met · <span style={{ color: STATUS_TONE["SLO MISS"] }}>SLO MISS</span> latency, freshness or deadline missed · <span style={{ color: STATUS_TONE["DATA LOSS"] }}>DATA LOSS</span> records dropped
        </span>
        <span>Select a row to open it in the studio →</span>
      </div>
    </div>
  );
}
