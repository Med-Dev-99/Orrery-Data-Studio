import { useEffect, useRef, useState } from "react";

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/:%.";

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Split-flap text: changed characters rattle through a few glyphs, settling left to right. */
export function useFlap(target: string, active = true): string {
  const [shown, setShown] = useState(target);
  const prev = useRef(target);
  useEffect(() => {
    if (!active || reducedMotion()) {
      setShown(target);
      prev.current = target;
      return;
    }
    const from = prev.current.padEnd(target.length, " ");
    prev.current = target;
    let step = 0;
    const timer = setInterval(() => {
      step++;
      let done = true;
      const out = target.split("").map((ch, k) => {
        if (from[k] === ch || step >= 3 + k * 0.7) return ch;
        done = false;
        return ch === " " ? " " : GLYPHS[(k * 7 + step * 5) % GLYPHS.length];
      });
      setShown(out.join(""));
      if (done) clearInterval(timer);
    }, 45);
    return () => clearInterval(timer);
  }, [target, active]);
  return shown;
}

/** A row of split-flap character cells (always dark, like a real board). */
export function FlapCells({ value, width, tone, size = "md" }: { value: string; width: number; tone?: string; size?: "sm" | "md" }) {
  const chars = value.slice(0, width).padEnd(width, " ").split("");
  const sm = size === "sm";
  return (
    <span className="flex gap-[2px]" aria-hidden>
      {chars.map((ch, k) => (
        <span
          key={k}
          className="relative flex items-center justify-center rounded-[3px] bg-[#1d1d1b] font-mono leading-none font-medium shadow-[inset_0_-1px_0_rgb(255_255_255/0.04),inset_0_1px_0_rgb(0_0_0/0.5)]"
          style={{ color: tone ?? "#e9e6dd", width: sm ? 14 : 17, height: sm ? 22 : 26, fontSize: sm ? 12 : 14 }}
        >
          {ch}
          <span className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-black/70" />
        </span>
      ))}
    </span>
  );
}

/** Width of a FlapCells row in px (for aligning headers). */
export const flapWidth = (n: number, size: "sm" | "md" = "md") => n * ((size === "sm" ? 14 : 17) + 2) - 2;

export const FLAP_TONE = { pass: "#58d68d", miss: "#f2c14e", loss: "#ff6b5e", dim: "#7d7a72" } as const;
