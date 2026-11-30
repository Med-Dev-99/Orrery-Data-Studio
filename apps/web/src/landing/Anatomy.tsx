import { useEffect, useRef, useState } from "react";
import { Scene, type Draw } from "./anim";
import { makeLog, makeOrchestrate, makeProcess, makeProduce, makeStore } from "./scenes";
import { cn } from "../components/ui";

interface Stage {
  n: string;
  title: string;
  head: string;
  text: string;
  /** What Preflight models at this stage (keep it true to the engine). */
  models: string;
  make: () => Draw;
  label: string;
}

const STAGES: Stage[] = [
  {
    n: "01",
    title: "Produce",
    head: "Sources are bursty.",
    text: "Apps spike on every release, devices report in waves, databases emit a change for every row. The average hides the minute that hurts.",
    models: "Daily curves, bursts, spikes and Black Fridays, per source.",
    make: makeProduce,
    label: "Three sources emitting events at different rhythms into an ingest endpoint, with a live arrivals-per-second chart",
  },
  {
    n: "02",
    title: "Log",
    head: "Every queue keeps a backlog.",
    text: "Events land in partitions and consumers read them in order. When reading falls behind, lag grows, and one hot key can swamp a single partition while the others idle.",
    models: "Partitions, retention, key skew, consumer lag.",
    make: makeLog,
    label: "Four Kafka partitions with messages appended, consumer positions and per-partition lag; one partition runs hot",
  },
  {
    n: "03",
    title: "Process",
    head: "Streams run on event time.",
    text: "Records are grouped into windows and emitted once the watermark passes. Stragglers become late data. Every operator has a ceiling it can't go past.",
    models: "Parallelism, checkpoints, delivery guarantees, error and late-data routes.",
    make: makeProcess,
    label: "Events falling into two-second windows; windows close when the watermark passes and emit aggregates; late events drop to a side output",
  },
  {
    n: "04",
    title: "Store",
    head: "Every commit is a file.",
    text: "Frequent small writes leave piles of small files that slow down every reader, until compaction rewrites them into a few big ones.",
    models: "Write and storage costs, small files, compaction, growth.",
    make: makeStore,
    label: "Commits landing as small Parquet files in hourly folders, then compacted into one large file",
  },
  {
    n: "05",
    title: "Orchestrate",
    head: "The 05:00 deadline doesn't move.",
    text: "Nightly models wait on each other and share one warehouse. Most nights they finish early; on a busy night the queue grows and the dashboard is late.",
    models: "Dependencies, warehouse queueing, schedules and deadlines.",
    make: makeOrchestrate,
    label: "A DAG of dbt models running in order, with a timeline racing a 05:00 deadline",
  },
];

/** Scroll-driven tour of a data platform: the text scrolls, the animated scene on the right follows. */
export function Anatomy() {
  const [active, setActive] = useState(0);
  const steps = useRef<Array<HTMLDivElement | null>>([]);
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.stage));
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    steps.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);
  const go = (i: number) => steps.current[i]?.scrollIntoView({ behavior: "smooth", block: "center" });
  return (
    <section id="anatomy" className="scroll-mt-20 border-t border-border py-24 sm:py-28">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <div className="flex items-center gap-2 font-mono text-[11px] font-medium tracking-[0.08em] text-subtle uppercase">
          <span className="text-accent">02</span>
          <span className="h-px w-6 bg-border-strong" />
          Anatomy of a data platform
        </div>
        <h2 className="mt-4 mb-0 max-w-[760px] text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">Five stages. Five places to fall behind.</h2>
        <div className="mt-10 grid gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:gap-14">
          <div>
            {STAGES.map((s, i) => (
              <div
                key={s.n}
                ref={(el) => {
                  steps.current[i] = el;
                }}
                data-stage={i}
                className="flex flex-col justify-center border-l-2 py-10 pl-6 transition-colors lg:min-h-[64vh] lg:py-0"
                style={{ borderColor: i === active ? "var(--accent)" : "var(--border)" }}
              >
                <div className="flex items-center gap-2 font-mono text-[11px] tracking-[0.08em] uppercase">
                  <span className={i === active ? "text-accent" : "text-subtle"}>{s.n}</span>
                  <span className="text-subtle">{s.title}</span>
                </div>
                <h3 className={cn("mt-3 mb-3 text-[26px] leading-tight font-semibold tracking-[-0.02em] transition-colors", i === active ? "text-foreground" : "text-foreground/55 lg:text-foreground/45")}>{s.head}</h3>
                <p className="m-0 max-w-[440px] text-[15px] leading-relaxed text-muted">{s.text}</p>
                <p className="mt-4 mb-0 max-w-[440px] font-mono text-[11.5px] leading-relaxed text-foreground/80">
                  <span className="text-accent">Preflight models →</span> {s.models}
                </p>
                <div className="mt-6 h-[300px] overflow-hidden rounded-[12px] border border-border bg-surface lg:hidden">
                  <Scene make={s.make} width={560} height={400} className="h-full w-full" label={s.label} />
                </div>
              </div>
            ))}
          </div>
          <div className="hidden lg:block">
            <div className="sticky top-24 overflow-hidden rounded-[14px] border border-border bg-surface shadow-[0_30px_60px_-40px_rgb(27_26_23/0.4)]">
              <div className="flex items-center gap-1 border-b border-border px-3 py-2.5" role="tablist" aria-label="Pipeline stage">
                {STAGES.map((s, i) => (
                  <button
                    key={s.n}
                    role="tab"
                    aria-selected={i === active}
                    onClick={() => go(i)}
                    className={cn("flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 font-mono text-[11px] tracking-[0.04em] uppercase transition-colors focus-ring", i === active ? "bg-foreground text-background" : "text-muted hover:bg-surface-2 hover:text-foreground")}
                  >
                    <span className={i === active ? "text-accent" : "text-subtle"}>{s.n}</span> {s.title}
                  </button>
                ))}
              </div>
              <div className="blueprint relative h-[min(460px,calc(100vh-11rem))] bg-background/50">
                {STAGES.map((s, i) => (
                  <div key={s.n} className={cn("absolute inset-0 transition-opacity duration-500", i === active ? "opacity-100" : "pointer-events-none opacity-0")} aria-hidden={i !== active}>
                    <Scene make={s.make} width={560} height={400} active={i === active} className="h-full w-full" label={s.label} />
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-3 border-t border-border px-4 py-2.5">
                <div className="flex flex-1 gap-1" aria-hidden>
                  {STAGES.map((s, i) => (
                    <span key={s.n} className={cn("h-1 flex-1 rounded-full transition-colors", i <= active ? "bg-accent" : "bg-surface-3")} />
                  ))}
                </div>
                <span className="font-mono text-[10.5px] text-subtle">Illustration · the simulator models each stage with real limits</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
