import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useStore } from "../store";
import { setFlag } from "../designs";
import { Button, cn, Kbd } from "../components/ui";
import { Logo } from "../components/Logo";

interface Step {
  /** data-tour attribute of the element to spotlight; none = centred card. */
  target?: string;
  title: string;
  body: ReactNode;
}

const STEPS: Step[] = [
  {
    title: "Welcome to Preflight",
    body: (
      <>
        Model a data architecture, simulate realistic load and failures, and read consumer lag, p99 latency, data loss and cost per component, <b>before anything is provisioned</b>.
        <br />
        <br />
        This tour takes about a minute.
      </>
    ),
  },
  {
    target: "library",
    title: "Pick the pieces",
    body: (
      <>
        Hundreds of real products (Kafka, Postgres, Snowflake, dbt, Hetzner servers…), each mapped to a behaviour model, plus generic building blocks. <b>Drag onto the canvas</b> or click to add.
      </>
    ),
  },
  {
    target: "canvas",
    title: "Connect them",
    body: (
      <>
        Data flows left to right. Drag from an <b>output port</b> (right edge) to an <b>input port</b> (left edge). Drop a connection on empty canvas to add the next component there. <b>Double-click</b> anywhere to add.
      </>
    ),
  },
  {
    target: "toolbar",
    title: "Whiteboard tools",
    body: (
      <>
        Add components, <b>notes</b> for open questions, auto-layout, fit to screen, undo. Shortcuts: <Kbd>A</Kbd> add, <Kbd>N</Kbd> note.
      </>
    ),
  },
  {
    target: "inspector",
    title: "Tune each piece",
    body: (
      <>
        Select a component for its metrics (throughput, capacity, utilization, p99 latency, cost) and parameters. Every metric has a <b>?</b> with its definition.
      </>
    ),
  },
  {
    target: "run",
    title: "Pick a scenario and simulate",
    body: (
      <>
        <b>Scenario</b> sets the conditions: baseline, a peak day, an incident. <b>Run simulation</b> runs it tick by tick and replays it on the canvas; <b>Monte Carlo</b> repeats it with sampled uncertainty.
      </>
    ),
  },
  {
    target: "readouts",
    title: "Read the headline metrics",
    body: (
      <>
        Monthly cost, peak utilization, SLOs met and the review score. <span className="text-ok">Green</span> is within headroom, <span className="text-warn">amber</span> is near capacity, <span className="text-bad">red</span> is saturated or failing.
      </>
    ),
  },
  {
    target: "dock",
    title: "Results and tools",
    body: (
      <>
        <b>Scenarios</b> runs every scenario side by side; then simulation replay, Monte Carlo, design review with one-click fixes, servers, runway and privacy. <b>Tools</b>: cost optimizer, AI architect, Terraform/Compose export, YAML.
      </>
    ),
  },
  {
    target: "help",
    title: "You're ready",
    body: (
      <>
        Replay this tour, open the glossary or the shortcuts from <b>Help</b>. Designs autosave in this browser; the design menu (top left) has new, open, share and export.
      </>
    ),
  },
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const CARD_W = 340;
const PAD = 6;

function measure(target?: string): Rect | undefined {
  if (!target) return undefined;
  const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return undefined;
  return { x: r.left - PAD, y: r.top - PAD, w: r.width + PAD * 2, h: r.height + PAD * 2 };
}

/** Puts the card beside the spotlight on the side with the most room, clamped to the viewport. */
function place(r: Rect | undefined, cardH: number): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!r) return { left: (vw - CARD_W) / 2, top: Math.max(24, (vh - cardH) / 2) };
  const gap = 14;
  const space = { right: vw - (r.x + r.w), left: r.x, bottom: vh - (r.y + r.h), top: r.y };
  const clampX = (x: number) => Math.max(12, Math.min(vw - CARD_W - 12, x));
  const clampY = (y: number) => Math.max(12, Math.min(vh - cardH - 12, y));
  if (space.right >= CARD_W + gap * 2) return { left: r.x + r.w + gap, top: clampY(r.y + Math.min(40, r.h / 2 - cardH / 2)) };
  if (space.left >= CARD_W + gap * 2) return { left: r.x - CARD_W - gap, top: clampY(r.y + Math.min(40, r.h / 2 - cardH / 2)) };
  if (space.bottom >= cardH + gap * 2) return { left: clampX(r.x + r.w / 2 - CARD_W / 2), top: r.y + r.h + gap };
  if (space.top >= cardH + gap * 2) return { left: clampX(r.x + r.w / 2 - CARD_W / 2), top: r.y - cardH - gap };
  // Big targets (the canvas): float inside, near the top.
  return { left: clampX(r.x + r.w / 2 - CARD_W / 2), top: clampY(r.y + 60) };
}

export function Tour() {
  const step = useStore((s) => s.tourStep);
  const [rect, setRect] = useState<Rect | undefined>();
  const [cardH, setCardH] = useState(220);
  const st = useStore.getState();
  const s = step !== null ? STEPS[step] : undefined;

  const finish = useCallback(() => {
    setFlag("tour-done");
    st.setTourStep(null);
  }, [st]);
  const go = useCallback(
    (d: number) => {
      const cur = useStore.getState().tourStep;
      if (cur === null) return;
      const next = cur + d;
      if (next >= STEPS.length) finish();
      else if (next >= 0) st.setTourStep(next);
    },
    [finish, st],
  );

  useLayoutEffect(() => {
    if (!s) return;
    const update = () => setRect(measure(s.target));
    update();
    window.addEventListener("resize", update);
    const t = setInterval(update, 400); // panels can move (dock opening, fonts loading)
    return () => {
      window.removeEventListener("resize", update);
      clearInterval(t);
    };
  }, [s]);

  useEffect(() => {
    if (step === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
      else if (e.key === "ArrowRight" || e.key === "Enter") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, go, finish]);

  if (step === null || !s) return null;
  const pos = place(rect, cardH);
  const last = step === STEPS.length - 1;
  return createPortal(
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={`Tour: ${s.title}`}>
      <svg className="absolute inset-0 h-full w-full" aria-hidden>
        <defs>
          <mask id="pf-tour-mask">
            <rect width="100%" height="100%" fill="white" />
            {rect && <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx="10" fill="black" style={{ transition: "all 260ms cubic-bezier(.2,.7,.2,1)" }} />}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="rgb(12 11 9 / 0.58)" mask="url(#pf-tour-mask)" />
      </svg>
      {rect && <div className="pointer-events-none absolute rounded-[10px] border-2 border-accent transition-all duration-[260ms]" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, boxShadow: "0 0 0 4px color-mix(in srgb, var(--accent) 18%, transparent)" }} />}
      <div
        key={step}
        ref={(el) => {
          if (el && Math.abs(el.offsetHeight - cardH) > 2) setCardH(el.offsetHeight);
        }}
        className="animate-fade-up absolute rounded-[10px] border border-border bg-surface p-4 text-foreground shadow-pop"
        style={{ left: pos.left, top: pos.top, width: CARD_W }}
      >
        <div className="flex items-center gap-2">
          {step === 0 ? <Logo size={20} /> : <span className="font-mono text-[10.5px] text-accent tabular">{String(step).padStart(2, "0")}</span>}
          <span className="eyebrow">{step === 0 ? "Quick tour" : `Step ${step} of ${STEPS.length - 1}`}</span>
          <button className="ml-auto flex size-6 items-center justify-center rounded-[5px] text-subtle hover:bg-surface-2 hover:text-foreground focus-ring" onClick={finish} aria-label="Close tour">
            <X size={14} />
          </button>
        </div>
        <h3 className="mt-2 mb-1.5 text-[16px] font-semibold tracking-tight">{s.title}</h3>
        <div className="text-[13px] leading-relaxed text-muted [&_b]:font-semibold [&_b]:text-foreground">{s.body}</div>
        <div className="mt-4 flex items-center gap-2">
          <div className="flex gap-1" aria-hidden>
            {STEPS.map((_, i) => (
              <span key={i} className={cn("h-1 rounded-full transition-all", i === step ? "w-4 bg-accent" : i < step ? "w-1.5 bg-foreground/40" : "w-1.5 bg-border-strong")} />
            ))}
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            {step === 0 ? (
              <Button variant="ghost" size="sm" onClick={finish}>
                Skip
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => go(-1)} aria-label="Previous step">
                <ArrowLeft size={13} /> Back
              </Button>
            )}
            <Button variant="accent" size="sm" onClick={() => go(1)} autoFocus>
              {step === 0 ? "Show me around" : last ? "Start building" : "Next"} {!last && <ArrowRight size={13} />}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
