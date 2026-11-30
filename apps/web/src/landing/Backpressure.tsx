import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Scene } from "./anim";
import { makeBackpressure, TOY, type ToyParams, type ToyStats } from "./scenes";
import { cn } from "../components/ui";

const PRESETS: Array<{ label: string; traffic: number; capacity: number; note: string }> = [
  { label: "Normal day", traffic: 1, capacity: 1, note: "The consumer keeps up with room to spare." },
  { label: "Black Friday ×3", traffic: 3, capacity: 1, note: "Twice what the consumer can take: the backlog grows every second." },
  { label: "Broker trouble", traffic: 1, capacity: 0.4, note: "Same traffic, the consumer slowed to 40%: lag appears out of nowhere." },
  { label: "Black Friday, scaled out", traffic: 3, capacity: 2.2, note: "More consumers before the spike: lag stays at zero." },
];

function fmtLag(s: number): string {
  if (s < 1) return "0 s";
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")} min`;
}

function fmtRecords(n: number): string {
  if (n < 1) return "0";
  if (n < 1e3) return Math.round(n).toString();
  if (n < 1e6) return `${(n / 1e3).toFixed(1)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

/** Interactive: one producer, one buffer, one consumer. Push the traffic, watch lag and loss. */
export function Backpressure() {
  const [traffic, setTraffic] = useState(1);
  const [capacity, setCapacity] = useState(1);
  const [reset, setReset] = useState(0);
  const params = useRef<ToyParams>({ traffic, capacity, reset });
  params.current = { traffic, capacity, reset };
  const latest = useRef<ToyStats | undefined>(undefined);
  const [stats, setStats] = useState<ToyStats>();
  useEffect(() => {
    const i = setInterval(() => latest.current && setStats({ ...latest.current }), 150);
    return () => clearInterval(i);
  }, []);
  const make = useCallback(
    () =>
      makeBackpressure(
        () => params.current,
        (s) => (latest.current = s),
      ),
    [],
  );
  const preset = PRESETS.find((p) => p.traffic === traffic && p.capacity === capacity);
  const load = stats ? stats.lambda / stats.mu : traffic / 1.5;
  return (
    <section id="feel" className="scroll-mt-20 border-t border-border bg-surface py-24 sm:py-28">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <div className="grid gap-8 lg:grid-cols-[0.8fr_1.2fr] lg:items-end">
          <div>
            <div className="flex items-center gap-2 font-mono text-[11px] font-medium tracking-[0.08em] text-subtle uppercase">
              <span className="text-accent">03</span>
              <span className="h-px w-6 bg-border-strong" />
              Interactive
            </div>
            <h2 className="mt-4 mb-0 text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">Feel the backpressure.</h2>
          </div>
          <p className="m-0 max-w-[560px] text-[16px] leading-relaxed text-muted">
            One producer, one bounded buffer, one consumer. Push arrivals past the consumer's capacity and the backlog grows linearly; once the buffer is full, records are dropped. A production platform chains dozens of these. Preflight simulates every one of them, tick by tick.
          </p>
        </div>
        <div className="mt-10 overflow-hidden rounded-[14px] border border-border bg-background">
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-3">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                onClick={() => {
                  setTraffic(p.traffic);
                  setCapacity(p.capacity);
                }}
                className={cn("h-8 rounded-[6px] border px-3 text-[12.5px] font-medium transition-colors focus-ring", preset === p ? "border-foreground bg-foreground text-background" : "border-border-strong bg-surface text-foreground hover:bg-surface-2")}
              >
                {p.label}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-3 text-[12.5px] text-muted">
              Traffic
              <input type="range" min={0.5} max={4} step={0.1} value={traffic} onChange={(e) => setTraffic(Number(e.target.value))} className="w-36 accent-[var(--accent)]" aria-label="Traffic multiplier" />
              <b className="w-10 font-mono font-medium text-foreground tabular">×{traffic.toFixed(1)}</b>
            </label>
            <button onClick={() => setReset((r) => r + 1)} className="flex h-8 items-center gap-1.5 rounded-[6px] px-2.5 text-[12.5px] text-muted hover:bg-surface-2 hover:text-foreground focus-ring" title="Empty the buffer">
              <RotateCcw size={13} /> Reset
            </button>
          </div>
          <div className="grid lg:grid-cols-[1fr_260px]">
            <div className="blueprint min-h-[260px] overflow-x-auto">
              <Scene make={make} width={640} height={250} className="h-[280px] min-w-[560px] w-full" label="A producer filling a buffer that a consumer drains; when traffic exceeds the consumer's capacity the buffer fills, lag grows and records are dropped" warmup={0} />
            </div>
            <dl className="m-0 grid grid-cols-2 gap-px border-t border-border bg-border lg:grid-cols-1 lg:border-t-0 lg:border-l">
              {[
                ["Arriving", stats ? `${fmtRecords(stats.lambda)}/s` : "—", undefined],
                ["Consumer capacity", stats ? `${fmtRecords(stats.mu)}/s` : "—", undefined],
                ["Utilization", `${Math.round(load * 100)}%`, load >= 1 ? "bad" : load >= 0.8 ? "warn" : "ok"],
                ["Consumer lag", stats ? fmtLag(stats.lag) : "—", stats && stats.lag > 60 ? "bad" : stats && stats.lag >= 1 ? "warn" : undefined],
                ["Records dropped", stats ? fmtRecords(stats.lost) : "0", stats && stats.lost > 0 ? "bad" : undefined],
              ].map(([k, v, tone]) => (
                <div key={k} className="bg-surface px-4 py-3">
                  <dt className="font-mono text-[10px] tracking-[0.08em] text-subtle uppercase">{k}</dt>
                  <dd className={cn("m-0 mt-1 font-mono text-[18px] font-medium tabular", tone === "bad" && "text-bad", tone === "warn" && "text-warn", tone === "ok" && "text-ok")}>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5 text-[12px] text-muted">
            <span>{preset?.note ?? (load >= 1 ? "More is arriving than the consumer can take: lag grows by the difference every second." : "The consumer keeps up.")}</span>
            <span className="font-mono text-[10.5px] text-subtle">
              Toy model · 1 s here = 1 simulated minute · buffer {fmtRecords(TOY.buffer)} records · lag = backlog ÷ capacity
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
