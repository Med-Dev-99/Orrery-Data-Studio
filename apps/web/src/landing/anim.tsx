/**
 * Tiny animation kit for the landing page: in-view and reduced-motion hooks, theme colours for canvas, and a
 * <Scene> that runs a canvas draw loop only while it is on screen (and draws one still frame for reduced motion).
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTheme } from "../theme";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      const m = window.matchMedia("(prefers-reduced-motion: reduce)");
      const on = () => setReduced(m.matches);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    } catch {
      return undefined;
    }
  }, []);
  return reduced;
}

export function useInView<T extends Element>(opts: { once?: boolean; rootMargin?: string; threshold?: number } = {}): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  const { once = false, rootMargin = "0px", threshold = 0 } = opts;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        setInView(e.isIntersecting);
        if (e.isIntersecting && once) io.disconnect();
      },
      { rootMargin, threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [once, rootMargin, threshold]);
  return [ref, inView];
}

export interface Tokens {
  bg: string;
  surface: string;
  surface2: string;
  surface3: string;
  fg: string;
  muted: string;
  subtle: string;
  border: string;
  borderStrong: string;
  accent: string;
  accentFg: string;
  ok: string;
  warn: string;
  bad: string;
  edge: string;
  edgeFlow: string;
  grid: string;
  dark: boolean;
}

export function readTokens(): Tokens {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim() || "#888888";
  return {
    bg: v("--background"),
    surface: v("--surface"),
    surface2: v("--surface-2"),
    surface3: v("--surface-3"),
    fg: v("--foreground"),
    muted: v("--muted-foreground"),
    subtle: v("--subtle-foreground"),
    border: v("--border"),
    borderStrong: v("--border-strong"),
    accent: v("--accent"),
    accentFg: v("--accent-foreground"),
    ok: v("--ok"),
    warn: v("--warn"),
    bad: v("--bad"),
    edge: v("--edge"),
    edgeFlow: v("--edge-flow"),
    grid: v("--grid"),
    dark: document.documentElement.dataset.theme === "dark",
  };
}

/** #rrggbb + alpha → rgba(). */
export function rgba(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export const MONO = `"IBM Plex Mono", ui-monospace, monospace`;
export const SANS = `"IBM Plex Sans Variable", "IBM Plex Sans", system-ui, sans-serif`;

export function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, o: { size?: number; color: string; font?: "mono" | "sans"; weight?: number; align?: CanvasTextAlign; spacing?: number }) {
  ctx.font = `${o.weight ?? (o.font === "sans" ? 500 : 400)} ${o.size ?? 10}px ${o.font === "sans" ? SANS : MONO}`;
  ctx.fillStyle = o.color;
  ctx.textAlign = o.align ?? "left";
  ctx.textBaseline = "middle";
  if (o.spacing && "letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${o.spacing}px`;
  ctx.fillText(s, x, y);
  if (o.spacing && "letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0px";
}

/** Seeded random so still frames and loops look the same every time. */
export function rng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Frame {
  /** Seconds since the scene started (only advances while visible). */
  t: number;
  dt: number;
  /** Logical size the draw function works in. */
  w: number;
  h: number;
  c: Tokens;
}

export type Draw = (ctx: CanvasRenderingContext2D, f: Frame) => void;

/**
 * Canvas scene. `make` builds the draw function (and its private state) once per mount. With `fit: "contain"` the
 * logical `width × height` box is scaled into the element; with `fit: "fill"` the logical size is the element size.
 */
export function Scene({ make, width, height, fit = "contain", className, label, active = true, warmup = 6 }: { make: () => Draw; width?: number; height?: number; fit?: "contain" | "fill"; className?: string; label: string; active?: boolean; warmup?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [wrap, inView] = useInView<HTMLDivElement>({ rootMargin: "120px" });
  const reduced = useReducedMotion();
  const theme = useTheme();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const draw = useMemo(make, []);
  const state = useRef({ t: 0, tokens: undefined as Tokens | undefined, warmed: false });

  useEffect(() => {
    state.current.tokens = undefined; // re-read colours after a theme change
  }, [theme]);

  useEffect(() => {
    const cv = canvas.current;
    const el = wrap.current;
    if (!cv || !el) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let last = performance.now();
    const paint = (dt: number) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (cw === 0 || ch === 0) return;
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
        cv.width = Math.round(cw * dpr);
        cv.height = Math.round(ch * dpr);
      }
      const tokens = (state.current.tokens ??= readTokens());
      const lw = fit === "fill" ? cw : (width ?? cw);
      const lh = fit === "fill" ? ch : (height ?? ch);
      const scale = fit === "fill" ? 1 : Math.min(cw / lw, ch / lh);
      const ox = (cw - lw * scale) / 2;
      const oy = (ch - lh * scale) / 2;
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
      ctx.clearRect(-ox / scale, -oy / scale, cw / scale, ch / scale);
      state.current.t += dt;
      draw(ctx, { t: state.current.t, dt, w: lw, h: lh, c: tokens });
    };
    // Warm up once so the first frame (and the reduced-motion still) is already populated.
    if (!state.current.warmed) {
      state.current.warmed = true;
      for (let i = 0; i < warmup * 30; i++) paint(1 / 30);
    } else paint(0);
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      paint(dt);
      raf = requestAnimationFrame(loop);
    };
    if (inView && active && !reduced) {
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }
    const ro = new ResizeObserver(() => paint(0));
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [inView, active, reduced, draw, fit, width, height, wrap, theme]);

  return (
    <div ref={wrap} className={className} role="img" aria-label={label}>
      <canvas ref={canvas} className="block h-full w-full" />
    </div>
  );
}

/** Counts up to `to` the first time it scrolls into view. */
export function CountUp({ to, duration = 1400, className }: { to: number; duration?: number; className?: string }) {
  const [ref, inView] = useInView<HTMLSpanElement>({ once: true });
  const reduced = useReducedMotion();
  const [v, setV] = useState(reduced ? to : 0);
  useEffect(() => {
    if (!inView || reduced) {
      if (reduced) setV(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [inView, reduced, to, duration]);
  return (
    <span ref={ref} className={className}>
      {v}
    </span>
  );
}

/** Reveals `lines` one character at a time once `start` is true; calls onDone when finished. */
export function useTypewriter(lines: string[], start: boolean, opts: { cps?: number; linePause?: number } = {}): { shown: string[]; done: boolean } {
  const reduced = useReducedMotion();
  const [n, setN] = useState(0);
  const total = lines.reduce((a, l) => a + l.length, 0) + lines.length;
  useEffect(() => {
    if (!start) return;
    if (reduced) {
      setN(total);
      return;
    }
    const cps = opts.cps ?? 45;
    let cur = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      cur++;
      setN(cur);
      if (cur >= total) return;
      // Pause a little at line ends, like output arriving.
      let acc = 0;
      let atEnd = false;
      for (const l of lines) {
        acc += l.length + 1;
        if (cur === acc) atEnd = true;
      }
      timer = setTimeout(tick, atEnd ? (opts.linePause ?? 260) : 1000 / cps);
    };
    timer = setTimeout(tick, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, reduced, total]);
  const shown: string[] = [];
  let left = n;
  for (const l of lines) {
    if (left <= 0) break;
    shown.push(l.slice(0, Math.min(l.length, left)));
    left -= l.length + 1;
  }
  return { shown, done: n >= total };
}
