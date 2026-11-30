import { useEffect, useState } from "react";
import { cn } from "../components/ui";

const STAGES = [
  { id: "how", label: "How it works" },
  { id: "anatomy", label: "Anatomy" },
  { id: "feel", label: "Backpressure" },
  { id: "recorder", label: "Incident replay" },
  { id: "checklist", label: "Checklist" },
  { id: "features", label: "Features" },
  { id: "templates", label: "Templates" },
  { id: "ci", label: "CI" },
];

/**
 * Page progress drawn as a pipeline in the left gutter: one node per section, a packet that travels as you scroll.
 * Only on wide screens, where the gutter has room.
 */
export function PipelineRail() {
  const [pos, setPos] = useState({ p: 0, active: -1, visible: false });
  useEffect(() => {
    let raf = 0;
    const measure = () => {
      raf = 0;
      const tops = STAGES.map((s) => {
        const el = document.getElementById(s.id);
        return el ? el.getBoundingClientRect().top + window.scrollY : Infinity;
      });
      const y = window.scrollY + window.innerHeight * 0.45;
      const last = document.getElementById(STAGES[STAGES.length - 1].id);
      const end = last ? last.getBoundingClientRect().bottom + window.scrollY : tops[tops.length - 1] + 600;
      let i = tops.findIndex((t, k) => y >= t && y < (tops[k + 1] ?? end));
      let p: number;
      if (y < tops[0]) {
        i = -1;
        p = 0;
      } else if (i === -1) {
        i = STAGES.length - 1;
        p = 1;
      } else {
        const next = tops[i + 1] ?? end;
        p = (i + Math.min(1, (y - tops[i]) / Math.max(1, next - tops[i]))) / (STAGES.length - 1);
      }
      setPos({ p: Math.min(1, p), active: i, visible: y > tops[0] - 40 && y < end + 200 });
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
    };
  }, []);
  return (
    <nav
      aria-label="Sections"
      className={cn("fixed top-1/2 left-6 z-30 hidden h-[56vh] -translate-y-1/2 transition-opacity duration-500 min-[1400px]:block", pos.visible ? "opacity-100" : "pointer-events-none opacity-0")}
    >
      <div className="relative h-full w-3">
        <span className="absolute top-0 bottom-0 left-1/2 w-px -translate-x-1/2 bg-border-strong" />
        <span className="absolute top-0 left-1/2 w-[2px] -translate-x-1/2 bg-accent transition-[height] duration-150" style={{ height: `${pos.p * 100}%` }} />
        {STAGES.map((s, i) => {
          const passed = i <= pos.active;
          return (
            <a
              key={s.id}
              href={`#${s.id}`}
              className="group absolute left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center"
              style={{ top: `${(i / (STAGES.length - 1)) * 100}%` }}
              aria-label={s.label}
              aria-current={i === pos.active ? "true" : undefined}
            >
              <span className={cn("block size-2.5 rounded-[3px] border-2 transition-colors", passed ? "border-accent bg-accent" : "border-border-strong bg-background")} />
              <span className={cn("absolute left-5 font-mono text-[10px] tracking-[0.06em] whitespace-nowrap uppercase transition-opacity", i === pos.active ? "text-foreground opacity-100" : "text-subtle opacity-0 group-hover:opacity-100")}>{s.label}</span>
            </a>
          );
        })}
        <span className="absolute left-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_4px_color-mix(in_srgb,var(--accent)_22%,transparent),0_0_14px_2px_color-mix(in_srgb,var(--accent)_50%,transparent)] transition-[top] duration-150" style={{ top: `${pos.p * 100}%` }} aria-hidden />
      </div>
    </nav>
  );
}
