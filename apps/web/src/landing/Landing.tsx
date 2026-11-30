import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Bot, Code2, FileInput, Moon, PencilRuler, Play, Receipt, ScanSearch, Server, Shuffle, Sun, TerminalSquare, Waves } from "lucide-react";
import facts from "./facts.json";
import { HeroInstrument } from "./HeroInstrument";
import { CountUp, rng, Scene, useInView, useTypewriter } from "./anim";
import { makeStreamField, type StreamInput } from "./scenes";
import { FlightRecorder } from "./FlightRecorder";
import { Departures } from "./Departures";
import { Conveyor } from "./Conveyor";
import { Anatomy } from "./Anatomy";
import { Backpressure } from "./Backpressure";
import { PipelineRail } from "./PipelineRail";
import { Link } from "../router";
import { toggleTheme, useTheme } from "../theme";
import { cn } from "../components/ui";
import { Logo } from "../components/Logo";
import { ShapeSvg } from "../studio/ShapeSvg";

/** Fades a block in the first time it scrolls into view. */
function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={cn("min-w-0", seen ? "animate-fade-up" : "opacity-0", className)} style={{ animationDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

function Eyebrow({ n, children }: { n?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 font-mono text-[11px] font-medium tracking-[0.08em] text-subtle uppercase">
      {n && <span className="text-accent">{n}</span>}
      {n && <span className="h-px w-6 bg-border-strong" />}
      {children}
    </div>
  );
}

function CTA({ href, children, variant = "accent", className }: { href: string; children: ReactNode; variant?: "accent" | "outline" | "ink" | "inverse"; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex h-11 items-center justify-center gap-2 rounded-[8px] px-5 text-[14px] font-medium whitespace-nowrap transition-colors focus-ring",
        variant === "accent" && "bg-accent text-accent-foreground hover:bg-accent-hover",
        variant === "ink" && "bg-foreground text-background hover:opacity-90",
        variant === "outline" && "border border-border-strong bg-surface text-foreground hover:bg-surface-2",
        variant === "inverse" && "border border-background/25 text-background hover:bg-background/10",
        className,
      )}
    >
      {children}
    </Link>
  );
}

function Nav() {
  const theme = useTheme();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header className={cn("sticky top-0 z-40 transition-[background-color,border-color]", scrolled ? "border-b border-border bg-background/85 backdrop-blur-md" : "border-b border-transparent")}>
      <nav className="mx-auto flex h-16 max-w-[1200px] items-center gap-6 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 rounded-[6px] focus-ring" aria-label="Preflight home">
          <Logo size={24} />
          <span className="text-[16px] font-semibold tracking-tight">Preflight</span>
        </Link>
        <div className="hidden items-center gap-6 text-[13.5px] text-muted md:flex">
          <a href="#how" className="hover:text-foreground">How it works</a>
          <a href="#checklist" className="hover:text-foreground">The checklist</a>
          <a href="#features" className="hover:text-foreground">Features</a>
          <a href="#templates" className="hover:text-foreground">Templates</a>
          <a href="#ci" className="hover:text-foreground">For CI</a>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={toggleTheme} className="flex size-9 items-center justify-center rounded-[8px] text-muted transition-colors hover:bg-surface-2 hover:text-foreground focus-ring" aria-label={theme === "dark" ? "Light theme" : "Dark theme"}>
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <Link href="/studio" className="inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-foreground px-3.5 text-[13px] font-medium text-background transition-opacity hover:opacity-90 focus-ring">
            Open the studio <ArrowRight size={14} />
          </Link>
        </div>
      </nav>
    </header>
  );
}

const WORDS = ["Load-test", "your", "data", "architecture"];
const WORDS_AFTER = ["it", "exists."];

function Word({ children, i, className }: { children: ReactNode; i: number; className?: string }) {
  return (
    <span className={cn("inline-block motion-safe:animate-[word_0.75s_cubic-bezier(.2,.7,.2,1)_both]", className)} style={{ animationDelay: `${120 + i * 70}ms` }}>
      {children}
    </span>
  );
}

function Hero() {
  const input = useRef<StreamInput>({ x: 0, y: 0, inside: false, moved: 0, spikes: [] });
  const last = useRef<{ x: number; y: number } | null>(null);
  const make = useCallback(() => makeStreamField(input), []);
  const [hint, setHint] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setHint(true), 2600);
    return () => clearTimeout(t);
  }, []);
  const local = (e: ReactPointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  return (
    <section
      className="relative overflow-hidden"
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse") return;
        const p = local(e);
        const prev = last.current;
        input.current.moved += prev ? Math.hypot(p.x - prev.x, p.y - prev.y) : 0;
        last.current = p;
        input.current.x = p.x;
        input.current.y = p.y;
        input.current.inside = p.y < 620;
      }}
      onPointerLeave={() => {
        input.current.inside = false;
        last.current = null;
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse" || (e.target as HTMLElement).closest("a,button")) return;
        const p = local(e);
        if (p.y < 620) input.current.spikes.push(p);
      }}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[640px] [mask-image:linear-gradient(to_bottom,black_50%,transparent)]" aria-hidden>
        <div className="h-full w-full [mask-image:radial-gradient(ellipse_46%_44%_at_50%_38%,rgb(0_0_0/0.16)_0%,rgb(0_0_0/0.16)_50%,black_100%)]">
          <Scene make={make} fit="fill" className="h-full w-full" label="Event stream" />
        </div>
      </div>
      <div className="relative mx-auto max-w-[1200px] px-4 pt-14 pb-10 sm:px-6 sm:pt-20">
        <div className="mx-auto max-w-[860px] text-center">
          <span className="animate-fade-up inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 font-mono text-[11px] tracking-[0.06em] text-muted uppercase">
            <span className="relative flex size-1.5">
              <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-60" />
              <span className="relative size-1.5 rounded-full bg-accent" />
            </span>
            Architecture simulation for data engineering
          </span>
          <h1 className="mt-6 mb-0 text-[44px] leading-[1.02] font-semibold tracking-[-0.035em] text-balance sm:text-[64px] lg:text-[76px]">
            {WORDS.map((w, i) => (
              <span key={w}>
                <Word i={i}>{w}</Word>{" "}
              </span>
            ))}
            <span className="relative inline-block">
              <Word i={WORDS.length} className="font-serif font-normal tracking-[-0.02em] text-accent italic">
                before
              </Word>
              <svg className="pointer-events-none absolute -bottom-[0.18em] left-[-4%] h-[0.42em] w-[108%] overflow-visible" viewBox="0 0 120 20" preserveAspectRatio="none" aria-hidden>
                <path id="takeoff" d="M2 15 C 34 15, 62 14, 86 9 S 112 2, 118 1" fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" pathLength={1} strokeDasharray="1" className="motion-safe:animate-[draw_1.1s_cubic-bezier(.5,0,.2,1)_0.85s_both]" vectorEffect="non-scaling-stroke" />
                <circle r="3.2" fill="var(--accent)" opacity="0" className="motion-reduce:hidden">
                  <animateMotion dur="1.1s" begin="0.85s" fill="freeze" path="M2 15 C 34 15, 62 14, 86 9 S 112 2, 118 1" />
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.08;0.8;1" dur="1.1s" begin="0.85s" fill="freeze" />
                </circle>
              </svg>
            </span>{" "}
            {WORDS_AFTER.map((w, i) => (
              <span key={w}>
                <Word i={WORDS.length + 1 + i}>{w}</Word>{" "}
              </span>
            ))}
          </h1>
          <p className="animate-fade-up mx-auto mt-6 mb-0 max-w-[640px] text-[17px] leading-relaxed text-pretty text-muted sm:text-[19px]" style={{ animationDelay: "750ms" }}>
            Model your pipelines with the products you actually run, replay realistic traffic, peak days and broker failures, and get consumer lag, p99 latency, data loss and cost for every component. Export the Terraform once the numbers hold.
          </p>
          <div className="animate-fade-up mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row" style={{ animationDelay: "880ms" }}>
            <CTA href="/studio">
              Open the studio <ArrowRight size={16} />
            </CTA>
            <CTA href="/studio?new=blank" variant="outline">
              <PencilRuler size={16} /> Start on a blank canvas
            </CTA>
          </div>
          <p className="animate-fade-up mt-4 mb-0 font-mono text-[11px] tracking-[0.04em] text-subtle" style={{ animationDelay: "980ms" }}>
            Runs in your browser · No account · Your designs stay on your machine
          </p>
          <p className={cn("mt-2 mb-0 hidden font-mono text-[10.5px] tracking-[0.04em] text-accent/80 transition-opacity duration-700 [@media(hover:hover)]:block", hint ? "opacity-100" : "opacity-0")}>
            ↖ Move your cursor through the stream to produce traffic · click to inject a spike
          </p>
        </div>
        <div className="animate-fade-up mt-14 sm:mt-16" style={{ animationDelay: "120ms" }}>
          <HeroInstrument />
          <p className="mt-3 mb-0 text-center text-[12px] text-subtle">Real engine output for the fraud-detection reference architecture: the analytic estimate, then two days simulated tick by tick.</p>
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  { n: "01", icon: PencilRuler, title: "Model", text: "Compose the architecture from real products or generic building blocks, on a blank canvas or from a reference architecture. Annotate open questions with notes." },
  { n: "02", icon: Play, title: "Simulate", text: "Pick a scenario (baseline, peak day, broker outage, poison pill) and run it tick by tick: bursty arrivals, autoscaling delay, backpressure, retries, batch windows." },
  { n: "03", icon: ScanSearch, title: "Verify", text: "Every SLO passes or fails. Add Monte Carlo runs for confidence intervals, apply design-review fixes, and read the cost of every component." },
  { n: "04", icon: Code2, title: "Ship", text: "Generate Terraform, Docker Compose, Kafka topic configs, alert rules, runbooks and an ADR, sized from the simulation." },
];

function How() {
  return (
    <section id="how" className="scroll-mt-20 py-24 sm:py-28">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <Reveal>
          <Eyebrow n="01">How it works</Eyebrow>
          <h2 className="mt-4 mb-0 max-w-[720px] text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">From diagram to evidence in four steps.</h2>
        </Reveal>
        <div className="relative mt-14">
          {/* A pipe runs through the four steps; a packet passes each stage in turn. */}
          <div className="pointer-events-none absolute inset-x-0 top-[37px] z-10 hidden h-px bg-[repeating-linear-gradient(90deg,var(--border-strong)_0_6px,transparent_6px_10px)] lg:block" aria-hidden>
            {[0, 1].map((k) => (
              <span key={k} className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_10px_2px_color-mix(in_srgb,var(--accent)_45%,transparent)] motion-safe:animate-[travel_6s_linear_infinite]" style={{ animationDelay: `${-k * 3}s` }} />
            ))}
          </div>
        <div className="grid gap-px overflow-hidden rounded-[12px] border border-border bg-border md:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <Reveal key={s.n} delay={i * 70} className="bg-surface">
              <div className="flex h-full flex-col p-6">
                <div className="flex items-center justify-between">
                  <span className="relative z-20 rounded-full border border-border bg-surface px-2 py-0.5 font-mono text-[12px] text-accent motion-safe:lg:animate-[pulse-ring_6s_linear_infinite]" style={{ animationDelay: `${i * 1.5 + 0.15}s` }}>
                    {s.n}
                  </span>
                  <s.icon size={18} strokeWidth={1.6} className="text-subtle" />
                </div>
                <h3 className="mt-10 mb-2 text-[20px] font-semibold tracking-tight">{s.title}</h3>
                <p className="m-0 text-[14px] leading-relaxed text-muted">{s.text}</p>
              </div>
            </Reveal>
          ))}
        </div>
        </div>
      </div>
    </section>
  );
}

function Checklist() {
  const [card, inView] = useInView<HTMLDivElement>({ once: true, rootMargin: "0px 0px -20% 0px" });
  const pk = facts.fraud.sim.peak;
  const goal = (n: string) => pk.goals.find((g) => g.name === n)!;
  const rows: Array<{ q: string; a: string; tone: "ok" | "bad" | "plain" }> = [
    { q: "Will it keep up at the peak?", a: `No. ${pk.worstLag} behind`, tone: "bad" },
    { q: "Fraud decision p99 under 2 s?", a: goal("fraud_decision").pass ? "Yes" : `No: p99 ${pk.decisionP99}`, tone: goal("fraud_decision").pass ? "ok" : "bad" },
    { q: "Any payment events lost?", a: goal("no_data_loss").pass ? "None" : `Yes: ${pk.lost} of ${pk.produced}`, tone: goal("no_data_loss").pass ? "ok" : "bad" },
    { q: "ML features ready by 05:00?", a: goal("features_ready").pass ? `Yes: ${pk.featuresReady}` : "No", tone: goal("features_ready").pass ? "ok" : "bad" },
    { q: "What does the month cost?", a: `${pk.cost}, under budget`, tone: "plain" },
  ];
  return (
    <section id="checklist" className="scroll-mt-20 border-t border-border bg-surface py-24 sm:py-28">
      <div className="mx-auto grid max-w-[1200px] items-start gap-14 px-4 sm:px-6 lg:grid-cols-[0.9fr_1.1fr]">
        <Reveal>
          <Eyebrow n="05">The checklist</Eyebrow>
          <h2 className="mt-4 mb-0 text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">
            Every design gets a <span className="font-serif font-normal text-accent italic">preflight</span> check.
          </h2>
          <p className="mt-6 mb-0 max-w-[460px] text-[16px] leading-relaxed text-muted">
            The questions on-call will ask at 19:30 on Black Friday, answered while the design is still a diagram, with numbers you can trace back to a source.
          </p>
          <div className="mt-8 rounded-[10px] border border-border bg-background p-4">
            <div className="eyebrow">What if the payments topic is down for an hour?</div>
            <p className="mt-2 mb-0 font-mono text-[12px] leading-relaxed text-foreground/85">{facts.fraud.blast}</p>
          </div>
        </Reveal>
        <Reveal delay={80}>
          <div ref={card} className="relative rounded-[6px] border border-border-strong bg-[color-mix(in_srgb,var(--surface)_70%,var(--background))] p-6 shadow-[0_24px_48px_-32px_rgb(27_26_23/0.35)] sm:p-8">
            <div className="flex items-start justify-between gap-4 border-b-2 border-foreground pb-3">
              <div>
                <div className="font-mono text-[11px] tracking-[0.14em] uppercase">Preflight checklist</div>
                <div className="mt-1 font-mono text-[11px] text-muted">realtime-fraud · {pk.title} · simulated</div>
              </div>
              <span
                className="inline-block rounded-[4px] border-2 border-bad px-2.5 py-1 font-mono text-[13px] font-semibold tracking-[0.14em] text-bad uppercase"
                style={inView ? { animation: "stamp 420ms cubic-bezier(.2,.7,.2,1) both", animationDelay: `${400 + rows.length * 420 + 150}ms` } : { opacity: 0 }}
              >
                No go
              </span>
            </div>
            <ol className="m-0 list-none p-0">
              {rows.map((r, i) => (
                <li key={r.q} className={cn("flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-dashed border-border-strong py-3.5 text-[14px] sm:flex-nowrap", inView ? "animate-fade-up" : "opacity-0")} style={{ animationDelay: `${400 + i * 420}ms` }}>
                  <span className="w-5 shrink-0 font-mono text-[11px] text-subtle">{String(i + 1).padStart(2, "0")}</span>
                  <span className="min-w-0 flex-1 sm:flex-none">{r.q}</span>
                  <span className="mx-1 hidden min-w-4 flex-1 translate-y-[-3px] border-b border-dotted border-border-strong sm:block" aria-hidden />
                  <span className={cn("w-full pl-8 font-mono text-[12px] font-medium tracking-[0.02em] uppercase sm:w-auto sm:shrink-0 sm:pl-0 sm:text-right", r.tone === "ok" && "text-ok", r.tone === "bad" && "text-bad")}>{r.a}</span>
                </li>
              ))}
            </ol>
            <p className="mt-4 mb-0 font-mono text-[10.5px] leading-relaxed text-subtle">From one minute-by-minute simulator run, the same one the studio replays. On paper the same design looks fine: busiest part {facts.fraud.normal.busiest}, {facts.fraud.normal.goalsPassed}/{facts.fraud.normal.goalsTotal} goals.</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

/** The delay curve draws itself the first time it is seen: calm day, evening rush, goal crossed, recovery. */
function DelayChart() {
  const [ref, inView] = useInView<SVGSVGElement>({ once: true, rootMargin: "0px 0px -15% 0px" });
  const d = "M0 108 C40 106 70 107 100 105 C130 103 150 106 180 102 C210 98 222 64 246 36 C262 20 282 22 300 46 C320 72 340 100 400 104";
  return (
    <svg ref={ref} viewBox="0 0 400 120" className="mt-6 w-full" aria-hidden>
      <text x="0" y="10" fontSize="9" fontFamily="var(--font-mono)" letterSpacing="0.08em" fill="var(--subtle-foreground)">
        FRAUD DECISION DELAY · ONE DAY
      </text>
      <line x1="0" y1="78" x2="400" y2="78" stroke="var(--bad)" strokeDasharray="4 4" opacity="0.7" />
      <text x="400" y="72" textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--bad)">
        GOAL 2 S
      </text>
      <path d={`${d} L400 120 L0 120 Z`} fill="color-mix(in srgb, var(--accent) 10%, transparent)" style={{ opacity: inView ? 1 : 0, transition: "opacity 800ms 1200ms" }} />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2.2" pathLength={1} strokeDasharray="1" style={{ strokeDashoffset: inView ? 0 : 1, transition: "stroke-dashoffset 2s cubic-bezier(.4,.1,.2,1) 200ms" }} />
      <text x="214" y="34" textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--muted-foreground)" style={{ opacity: inView ? 1 : 0, transition: "opacity 400ms 1400ms" }}>
        EVENING RUSH ×3
      </text>
      {inView && (
        <circle r="4" fill="var(--bad)" style={{ opacity: 0, animation: "fade-up 300ms 1350ms both" }} cx="226" cy="78">
          <animate attributeName="r" values="4;9;4" dur="1.6s" begin="1.4s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.9;0.2;0.9" dur="1.6s" begin="1.4s" repeatCount="indefinite" />
        </circle>
      )}
    </svg>
  );
}

const RUN_SAMPLES = (() => {
  const r = rng(30);
  // 30 cost outcomes around a median, slightly right-skewed like real bills.
  return Array.from({ length: 30 }, () => {
    const u = r() + r() + r() - 1.5;
    return Math.max(0, Math.min(0.999, 0.42 + u * 0.22 + (u > 0 ? u * 0.08 : 0)));
  });
})();

/** Thirty simulated runs land one by one into a histogram; then the p10–p90 range appears. Loops while visible. */
function RunsDots() {
  const [ref, inView] = useInView<HTMLDivElement>({ rootMargin: "0px 0px -10% 0px" });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!inView) return;
    const t = setInterval(() => setN((v) => (v >= 30 + 28 ? 0 : v + 1)), 110);
    return () => clearInterval(t);
  }, [inView]);
  const shown = Math.min(30, n);
  const bins = 14;
  const counts = new Array(bins).fill(0);
  const sorted = [...RUN_SAMPLES].sort((a, b) => a - b);
  const p10 = sorted[2];
  const p50 = sorted[14];
  const p90 = sorted[26];
  return (
    <div ref={ref} className="mt-5" aria-hidden>
      <div className="flex items-baseline justify-between font-mono text-[9.5px] tracking-[0.08em] text-subtle uppercase">
        <span>Monthly cost · run {shown}/30</span>
        <span className={cn("transition-opacity", shown >= 30 ? "text-accent opacity-100" : "opacity-0")}>P10–P90</span>
      </div>
      <div className="relative mt-2 h-[92px] border-b border-border-strong">
        {RUN_SAMPLES.slice(0, shown).map((v, i) => {
          const b = Math.floor(v * bins);
          const stack = counts[b]++;
          return <span key={i} className="animate-fade-up absolute size-[9px] rounded-full bg-foreground/75" style={{ left: `calc(${((b + 0.5) / bins) * 100}% - 4.5px)`, bottom: 2 + stack * 11 }} />;
        })}
        <div className={cn("absolute -bottom-px h-[3px] rounded-full bg-accent transition-opacity duration-500", shown >= 30 ? "opacity-100" : "opacity-0")} style={{ left: `${p10 * 100}%`, width: `${(p90 - p10) * 100}%` }} />
        <div className={cn("absolute top-0 -bottom-px w-px bg-accent transition-opacity duration-500", shown >= 30 ? "opacity-100" : "opacity-0")} style={{ left: `${p50 * 100}%` }} />
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[9.5px] text-subtle">
        <span>cheaper</span>
        <span className={cn("text-accent transition-opacity", shown >= 30 ? "opacity-100" : "opacity-0")}>median</span>
        <span>dearer</span>
      </div>
    </div>
  );
}

function Features() {
  const cards: Array<{ icon: typeof Waves; title: string; text: string; visual?: ReactNode }> = [
    {
      icon: Waves,
      title: "A simulator, not a calculator",
      text: "Traffic bursts, autoscaling delays, queues and backpressure, retries, batch windows, CPU contention on shared servers and incidents, tick by tick, then replayed on your canvas.",
      visual: <DelayChart />,
    },
    {
      icon: Shuffle,
      title: "Monte Carlo, not a point estimate",
      text: "Uncertain inputs (service times, burstiness, prices) are sampled across runs: SLO pass probabilities and a P10–P90 cost range instead of a single number.",
      visual: <RunsDots />,
    },
    { icon: ScanSearch, title: "Design review with auto-fixes", text: "Reliability, performance, cost, privacy and operations rules. Each finding says why it matters; many fix themselves in one click." },
    { icon: Server, title: "Your own servers, priced", text: `${facts.catalog.serverPlans} VPS and dedicated plans from ${facts.catalog.providers} providers. CPU, memory, disk, traffic and backups per server, with the real monthly bill.` },
    { icon: Bot, title: "An AI architect that shows its work", text: "Describe what you need. Claude drafts candidate designs and checks every claim in the simulator before recommending one." },
    { icon: FileInput, title: "Import what you already run", text: "Start from your dbt manifest, Terraform state or OpenLineage events instead of a blank page." },
    { icon: Code2, title: "Infrastructure as code, sized", text: `${facts.catalog.exportTargets} export targets: Terraform, Docker Compose, Kubernetes, Kafka topics, dbt, Airflow, Dagster, alerts, runbooks and an ADR.` },
    { icon: Receipt, title: "Every price has a source", text: "A price book that records where each number comes from and how sure it is, in your currency." },
  ];
  return (
    <section id="features" className="scroll-mt-20 border-t border-border py-24 sm:py-28">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <Reveal>
          <Eyebrow n="06">Features</Eyebrow>
          <h2 className="mt-4 mb-0 max-w-[760px] text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">Everything between the whiteboard and production.</h2>
        </Reveal>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {cards.map((c, i) => (
            <Reveal key={c.title} delay={(i % 4) * 60} className={cn((i === 0 || i === 1) && "sm:col-span-2", (i === 6 || i === 7) && "lg:col-span-2")}>
              <article className="flex h-full flex-col rounded-[12px] border border-border bg-surface p-6 transition-colors hover:border-border-strong">
                <span className="flex size-9 items-center justify-center rounded-[8px] border border-border bg-background">
                  <c.icon size={17} strokeWidth={1.7} />
                </span>
                <h3 className="mt-5 mb-2 text-[17px] font-semibold tracking-tight">{c.title}</h3>
                <p className="m-0 text-[14px] leading-relaxed text-muted">{c.text}</p>
                {c.visual}
              </article>
            </Reveal>
          ))}
        </div>
        <Reveal>
          <dl className="mt-16 grid grid-cols-2 gap-px overflow-hidden rounded-[12px] border border-border bg-border lg:grid-cols-4">
            {[
              [facts.catalog.products, "real products"],
              [facts.catalog.models, "behaviour models"],
              [facts.catalog.serverPlans, "server plans"],
              [facts.catalog.exportTargets, "export targets"],
            ].map(([n, l]) => (
              <div key={l} className="bg-surface px-6 py-7">
                <dt className="font-mono text-[11px] tracking-[0.06em] text-subtle uppercase">{l}</dt>
                <dd className="m-0 mt-2 text-[44px] leading-none font-semibold tracking-[-0.04em] tabular">
                  <CountUp to={Number(n)} />
                </dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </div>
    </section>
  );
}

function Templates() {
  return (
    <section id="templates" className="scroll-mt-20 border-t border-border bg-surface py-24 sm:py-28">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <Reveal className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div>
            <Eyebrow n="07">Templates</Eyebrow>
            <h2 className="mt-4 mb-0 max-w-[640px] text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">Start from a reference architecture.</h2>
          </div>
          <p className="m-0 max-w-[380px] text-[15px] leading-relaxed text-muted">Fraud detection, CDC lakehouse, IoT telemetry, batch ELT, self-hosted SaaS and LLM enrichment, each with traffic profiles, SLOs and failure scenarios. Fork one, break it, fix it.</p>
        </Reveal>
        <Reveal className="mt-10">
          <Departures />
        </Reveal>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Reveal className="sm:col-span-2 lg:col-span-3">
            <Link href="/studio?new=blank" className="group flex h-full flex-col overflow-hidden rounded-[12px] border border-dashed border-border-strong bg-background transition-colors hover:border-foreground/50 focus-ring sm:flex-row">
              <span className="blueprint flex h-32 shrink-0 items-center justify-center border-b border-dashed border-border-strong sm:h-auto sm:w-72 sm:border-r sm:border-b-0">
                <span className="flex size-12 items-center justify-center rounded-[10px] border border-border-strong bg-surface text-foreground transition-transform group-hover:scale-105">
                  <PencilRuler size={20} strokeWidth={1.6} />
                </span>
              </span>
              <span className="flex flex-1 flex-col justify-center gap-1 p-6">
                <span className="flex items-center gap-1.5 text-[17px] font-semibold">
                  Or start on a blank canvas <ArrowUpRight size={16} className="text-subtle transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </span>
                <span className="max-w-[560px] text-[14px] leading-relaxed text-muted">An empty whiteboard: double-click to add a component, drag between dots to connect, drop sticky notes for open questions. The checklist on the right tells you what to do next.</span>
              </span>
            </Link>
          </Reveal>
          {facts.templates.map((t, i) => (
            <Reveal key={t.id} delay={(i % 3) * 60}>
              <Link href={`/studio?template=${t.id}`} className="template-card group flex h-full flex-col overflow-hidden rounded-[12px] border border-border bg-background transition-colors hover:border-border-strong focus-ring">
                <span className="blueprint relative block h-40 border-b border-border">
                  <ShapeSvg shape={t.shape} className="h-full w-full p-4" />
                  <span className="absolute top-3 left-3 rounded-[4px] border border-border bg-surface px-1.5 py-px font-mono text-[10px] tracking-[0.06em] text-muted uppercase">{t.tag}</span>
                </span>
                <span className="grid gap-1 p-5">
                  <span className="flex items-center gap-1.5 text-[15px] font-semibold">
                    {t.title} <ArrowUpRight size={15} className="text-subtle transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </span>
                  <span className="line-clamp-2 text-[13px] leading-snug text-muted">{t.description}</span>
                  <span className="mt-2 font-mono text-[11px] text-subtle">
                    {t.components} components · {t.scenarios} traffic scenario{t.scenarios === 1 ? "" : "s"}
                  </span>
                </span>
              </Link>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

function Terminal({ onDone }: { onDone: () => void }) {
  const [ref, inView] = useInView<HTMLDivElement>({ once: true, rootMargin: "0px 0px -20% 0px" });
  const lines = ["$ preflight diff main.yaml pr.yaml --scenario baseline", "  comparing main with this pull request…", `  ${facts.ci.change}`, `✗ ${facts.ci.regressions} regression${facts.ci.regressions === 1 ? "" : "s"} · exit code 1`];
  const { shown, done } = useTypewriter(lines, inView, { cps: 38, linePause: 420 });
  useEffect(() => {
    if (done) onDone();
  }, [done, onDone]);
  return (
    <div ref={ref} className="mt-8 overflow-hidden rounded-[10px] border border-border bg-[#141412] text-[#e9e6dd]">
      <div className="flex items-center gap-2 border-b border-white/10 px-4 py-2.5 font-mono text-[11px] text-white/50">
        <TerminalSquare size={13} /> terminal · CI job
      </div>
      <pre className="m-0 min-h-[118px] overflow-x-auto p-4 font-mono text-[12.5px] leading-relaxed" aria-label={lines.join("\n")}>
        {shown.map((l, i) => (
          <div key={i} className={l.startsWith("✗") ? "text-[#ff7a6e]" : l.startsWith("$") ? "" : "text-white/55"}>
            {l.startsWith("$") ? (
              <>
                <span className="text-white/40">$</span>
                {l.slice(1)}
              </>
            ) : (
              l
            )}
            {i === shown.length - 1 && !done && <span className="ml-px inline-block h-[1.05em] w-[7px] translate-y-[2px] bg-[#e9e6dd] motion-safe:animate-[blink_1s_step-end_infinite]" />}
          </div>
        ))}
        {shown.length === 0 && <span className="inline-block h-[1.05em] w-[7px] translate-y-[2px] bg-[#e9e6dd] motion-safe:animate-[blink_1s_step-end_infinite]" />}
      </pre>
    </div>
  );
}

function CI() {
  const ci = facts.ci;
  const [ran, setRan] = useState(false);
  const onRan = useCallback(() => setRan(true), []);
  const step = (i: number) => (ran ? { className: "animate-fade-up", style: { animationDelay: `${i * 260}ms` } } : { className: "opacity-0", style: {} });
  return (
    <section id="ci" className="scroll-mt-20 border-t border-border py-24 sm:py-28">
      <div className="mx-auto grid max-w-[1200px] items-center gap-14 px-4 sm:px-6 lg:grid-cols-2">
        <Reveal>
          <Eyebrow n="08">For CI</Eyebrow>
          <h2 className="mt-4 mb-0 text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">Catch the regression in the pull request.</h2>
          <p className="mt-6 mb-0 max-w-[480px] text-[16px] leading-relaxed text-muted">
            The design is a YAML file in your repository. The same engine runs in the terminal, in CI and inside your editor's AI assistant (MCP), so every change gets a behaviour diff before it merges.
          </p>
          <Terminal onDone={onRan} />
        </Reveal>
        <Reveal delay={80}>
          <div className="overflow-hidden rounded-[12px] border border-border bg-surface shadow-[0_24px_48px_-32px_rgb(27_26_23/0.35)]">
            <div className="flex items-center gap-2 border-b border-border px-5 py-3.5">
              {ran ? (
                <span className={cn("animate-fade-up flex size-5 items-center justify-center rounded-full text-[11px] font-bold text-white", ci.blocked ? "bg-bad" : "bg-ok")}>{ci.blocked ? "✕" : "✓"}</span>
              ) : (
                <span className="spinner size-4 text-subtle" />
              )}
              <span className="text-[14px] font-semibold">{ran ? `Preflight check ${ci.blocked ? "failed" : "passed"}` : "Preflight check running…"}</span>
              <span className="ml-auto hidden font-mono text-[11px] text-subtle sm:inline">pull request · cost cut</span>
            </div>
            <div className="px-5 pt-4 pb-2">
              <div className="font-mono text-[12px] text-muted">
                Change: <span className="text-foreground">{ci.change}</span>
              </div>
            </div>
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="font-mono text-[10.5px] tracking-[0.06em] text-subtle uppercase">
                  <th className="px-5 py-2 text-left font-medium">Metric</th>
                  <th className="px-3 py-2 text-right font-medium">main</th>
                  <th className="px-5 py-2 text-right font-medium">this PR</th>
                </tr>
              </thead>
              <tbody className="[&_td]:border-t [&_td]:border-border">
                <tr {...step(0)}>
                  <td className="px-5 py-2.5">Monthly cost</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular">{ci.baseCost}</td>
                  <td className="px-5 py-2.5 text-right font-mono text-ok tabular">{ci.headCost}</td>
                </tr>
                <tr {...step(1)}>
                  <td className="px-5 py-2.5">Busiest part</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular">{ci.baseBusiest}</td>
                  <td className="px-5 py-2.5 text-right font-mono text-bad tabular">{ci.headBusiest}</td>
                </tr>
                <tr {...step(2)}>
                  <td className="px-5 py-2.5">
                    {ci.goal} <span className="font-mono text-[10px] text-subtle">estimate</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular">{ci.baseGoal}</td>
                  <td className="px-5 py-2.5 text-right font-mono text-bad tabular">{ci.headGoal}</td>
                </tr>
              </tbody>
            </table>
            <div className={cn("border-t border-border bg-bad/5 px-5 py-3.5 text-[13px] leading-snug", step(3).className)} style={step(3).style}>
              <b className="font-semibold text-bad">Merge blocked.</b> <span className="text-muted">Saves {ci.saving} a month, but fraud scoring can no longer keep up on a normal day.</span>
              <div className="mt-1.5 font-mono text-[10.5px] text-subtle">Quick check (instant estimate). Add --runs 30 to fly it minute by minute.</div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section className="px-4 pb-24 sm:px-6">
      <Reveal className="mx-auto max-w-[1200px]">
        <div className="relative overflow-hidden rounded-[16px] border border-white/[0.07] bg-[#141412] px-6 py-16 text-[#f3f2ee] sm:px-14 sm:py-20">
          <div className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(to_right,currentColor_1px,transparent_1px),linear-gradient(to_bottom,currentColor_1px,transparent_1px)] [background-size:32px_32px] [mask-image:linear-gradient(to_left,black,transparent_70%)]" aria-hidden />
          {/* Final approach: a runway in perspective, lights rushing in, a strobe running down the centreline. */}
          <div className="pointer-events-none absolute inset-y-0 right-0 hidden w-[54%] overflow-hidden lg:block" aria-hidden>
            <div className="absolute inset-x-[12%] top-[8%] h-32 rounded-full bg-accent/30 blur-3xl" />
            <div className="absolute inset-x-0 top-[34%] h-px bg-gradient-to-r from-transparent via-white/35 to-transparent" />
            <div className="absolute inset-x-0 top-[34%] bottom-0 [perspective:300px] [perspective-origin:50%_0%]">
              <div className="absolute top-0 left-1/2 h-[300%] w-[210px] -translate-x-1/2 [transform-origin:50%_0%] [transform:rotateX(80deg)] [mask-image:linear-gradient(to_bottom,transparent,black_10%)]">
                <div className="absolute inset-0 border-x border-white/20 bg-white/[0.04]" />
                <div className="runway-lights absolute inset-y-0 -left-[8px] w-4 text-[#f3f2ee] [filter:drop-shadow(0_0_4px_currentColor)] motion-reduce:animate-none" />
                <div className="runway-lights absolute inset-y-0 -right-[8px] w-4 text-[#f3f2ee] [filter:drop-shadow(0_0_4px_currentColor)] motion-reduce:animate-none" />
                <div className="runway-lights absolute top-0 -left-[34px] h-[9%] w-4 text-accent [filter:drop-shadow(0_0_6px_currentColor)] motion-reduce:animate-none" />
                <div className="runway-lights absolute top-0 -right-[34px] h-[9%] w-4 text-accent [filter:drop-shadow(0_0_6px_currentColor)] motion-reduce:animate-none" />
                <div className="runway-center absolute inset-y-0 left-1/2 w-[6px] -translate-x-1/2 text-white/50 motion-reduce:animate-none" />
                <div className="absolute inset-x-[18%] top-[8%] h-[3%] [background-image:repeating-linear-gradient(90deg,var(--accent)_0_10px,transparent_10px_18px)] opacity-80" />
                <span className="absolute left-1/2 size-4 -translate-x-1/2 rounded-full bg-accent shadow-[0_0_30px_10px_color-mix(in_srgb,var(--accent)_60%,transparent)] motion-safe:animate-[rabbit_1.3s_ease-in_infinite] motion-reduce:hidden" />
              </div>
            </div>
          </div>
          <div className="relative max-w-[680px]">
            <div className="font-mono text-[11px] tracking-[0.08em] text-white/50 uppercase">Before you provision anything</div>
            <h2 className="mt-4 mb-0 text-[36px] leading-[1.05] font-semibold tracking-[-0.03em] text-balance sm:text-[52px]">
              Find the bottleneck <span className="font-serif font-normal text-accent italic">before</span> production does.
            </h2>
            <p className="mt-5 mb-0 max-w-[520px] text-[16px] leading-relaxed text-white/65">Open the studio, start from a reference architecture or a blank canvas, and get a first verdict in minutes. A short guided tour shows you around.</p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <CTA href="/studio">
                Open the studio <ArrowRight size={16} />
              </CTA>
              <CTA href="/studio?new=blank" variant="inverse" className="border-white/25 text-white hover:bg-white/10">
                <PencilRuler size={16} /> Blank canvas
              </CTA>
            </div>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 py-10 sm:px-6 md:flex-row md:items-start">
        <div className="max-w-sm">
          <div className="flex items-center gap-2">
            <Logo size={20} />
            <span className="text-[14px] font-semibold tracking-tight">Preflight</span>
          </div>
          <p className="mt-3 mb-0 text-[12.5px] leading-relaxed text-muted">Design, simulate, verify and ship data architectures before you build them.</p>
        </div>
        <div className="flex gap-10 text-[13px] md:ml-auto">
          <div className="grid gap-2">
            <span className="eyebrow">Product</span>
            <Link href="/studio" className="text-muted hover:text-foreground">Studio</Link>
            <a href="#templates" className="text-muted hover:text-foreground">Templates</a>
            <a href="#how" className="text-muted hover:text-foreground">How it works</a>
          </div>
          <div className="grid gap-2">
            <span className="eyebrow">Start</span>
            <Link href="/studio?new=blank" className="text-muted hover:text-foreground">Blank canvas</Link>
            <Link href="/studio?template=realtime-fraud" className="text-muted hover:text-foreground">Fraud template</Link>
            <Link href="/studio?template=selfhosted-saas" className="text-muted hover:text-foreground">Self-hosted template</Link>
          </div>
        </div>
      </div>
      <div className="mx-auto max-w-[1200px] border-t border-border px-4 py-5 font-mono text-[10.5px] leading-relaxed text-subtle sm:px-6">Numbers are model estimates from a sourced price book and published product limits. Calibrate with your own telemetry to tighten them.</div>
    </footer>
  );
}

export function Landing() {
  useEffect(() => {
    document.title = "Preflight · Load-test your data architecture before it exists";
    document.documentElement.style.scrollBehavior = "smooth";
    return () => {
      document.documentElement.style.scrollBehavior = "";
    };
  }, []);
  return (
    <div className="min-h-screen bg-background text-[15px] text-foreground">
      <Nav />
      <PipelineRail />
      <main>
        <Hero />
        <Conveyor />
        <How />
        <Anatomy />
        <Backpressure />
        <FlightRecorder />
        <Checklist />
        <Features />
        <Templates />
        <CI />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}
