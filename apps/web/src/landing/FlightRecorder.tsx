import { useEffect, useMemo, useRef, useState } from "react";
import facts from "./facts.json";
import { Scene, rgba, roundRect, text, type Draw } from "./anim";
import { luminance } from "../color";

import { landingImageUrl, type LandingLogo as Logo } from "./LogoSvg";

const imageCache = new Map<string, HTMLImageElement>();
/** A logo loaded once: avatar images by URL, SVG marks rasterised (fill = colour for single-colour marks). */
function logoImage(logo: Logo, fill: string): HTMLImageElement {
  const key = "image" in logo ? logo.image : `${logo.body.length}:${logo.body.slice(0, 40)}:${fill}`;
  let img = imageCache.get(key);
  if (!img) {
    img = new Image();
    if ("image" in logo) img.src = landingImageUrl(logo.image);
    else {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${logo.viewBox}" width="64" height="64"${logo.hex ? ` fill="${fill}"` : ""}>${logo.body}</svg>`;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    imageCache.set(key, img);
  }
  return img;
}
import { cn } from "../components/ui";

const R = facts.recorder as Omit<typeof facts.recorder, "lag" | "load"> & { lag: Record<string, number[]>; load: Record<string, number[]> };
const N = R.traffic.length;
const HERO = facts.fraud.nodes;
const W = 172;
const H = 66;
const POS: Record<string, { x: number; y: number }> = {
  mobile_app: { x: 16, y: 60 },
  ingest_api: { x: 230, y: 60 },
  payments: { x: 444, y: 60 },
  fraud_scoring: { x: 658, y: 60 },
  fraud_alerts: { x: 872, y: 60 },
  lake_writer: { x: 658, y: 206 },
  lakehouse: { x: 872, y: 206 },
};
const SCENE = { w: 1080, h: 470 };
const DAY = 86400;
const tAt = (i: number) => R.start + i * R.step;
const at = (arr: number[], i: number) => {
  const a = Math.floor(i);
  const b = Math.min(arr.length - 1, a + 1);
  return arr[a] + (arr[b] - arr[a]) * (i - a);
};
const clock = (t: number) => `${String(Math.floor(t / 3600) % 24).padStart(2, "0")}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}`;
function dur(s: number): string {
  if (s < 1) return "0 s";
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")}`;
}
const avgTraffic = R.traffic.reduce((a, b) => a + b, 0) / N;
const maxTraffic = Math.max(...R.traffic);
const maxLag = Math.max(...R.lag.fraud_scoring);
const lossStart = R.events.find((e) => /data loss started/.test(e.message))?.t ?? Infinity;
const lossEnd = R.events.find((e) => e.t > lossStart && e.component === "mobile_app" && /recovered/.test(e.message))?.t ?? Infinity;
// "19:30 ×3 for 2h" from the scenario spec (facts.fraud.traffic.spike).
const spikeMatch = /(\d\d):(\d\d).*for (\d+(?:\.\d+)?)h/.exec(facts.fraud.traffic.spike);
const spikeStart = spikeMatch ? Number(spikeMatch[1]) * 3600 + Number(spikeMatch[2]) * 60 : 0;
const spikeEnd = spikeMatch ? spikeStart + Number(spikeMatch[3]) * 3600 : 0;

function makeCockpit(index: () => number): Draw {
  const phase: Record<string, number> = {};
  return (ctx, { t: ft, dt, c }) => {
    const i = index();
    const t = tAt(i);
    const r = at(R.traffic, i) / avgTraffic;
    const loss = t >= lossStart && t < lossEnd;
    const lagOf = (id: string) => at(R.lag[id], i);
    const loadOf = (id: string) => at(R.load[id], i);
    // Flows.
    for (const [a, b] of facts.fraud.flows) {
      const s = POS[a];
      const e = POS[b];
      const sx = s.x + W;
      const sy = s.y + H / 2;
      const tx = e.x;
      const ty = e.y + H / 2;
      const dx = Math.max(30, (tx - sx) * 0.5);
      const hot = loadOf(b) >= 1 || lagOf(b) > 60;
      ctx.strokeStyle = hot ? c.bad : c.edge;
      ctx.lineWidth = hot ? 2.4 : 1.6;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(sx + dx, sy, tx - dx, ty, tx, ty);
      ctx.stroke();
      const key = `${a}-${b}`;
      phase[key] = ((phase[key] ?? 0) + dt * (0.25 + 0.35 * r)) % 1;
      const n = Math.max(1, Math.round(2 * r));
      for (let k = 0; k < n; k++) {
        const u = (phase[key] + k / n) % 1;
        const v = 1 - u;
        const x = v * v * v * sx + 3 * v * v * u * (sx + dx) + 3 * v * u * u * (tx - dx) + u * u * u * tx;
        const y = v * v * v * sy + 3 * v * v * u * sy + 3 * v * u * u * ty + u * u * u * ty;
        ctx.fillStyle = hot ? c.bad : c.edgeFlow;
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Components.
    for (const nd of HERO) {
      const p = POS[nd.id];
      const source = nd.id === "mobile_app";
      const load = loadOf(nd.id);
      const lag = lagOf(nd.id);
      const bad = (source && loss) || load >= 1 || lag > 60;
      const warn = !bad && (load >= 0.8 || lag > 5);
      const col = bad ? c.bad : warn ? c.warn : c.ok;
      if (bad) {
        roundRect(ctx, p.x - 5, p.y - 5, W + 10, H + 10, 13);
        ctx.fillStyle = rgba(c.bad, 0.12 + 0.07 * Math.sin(ft * 5));
        ctx.fill();
      }
      roundRect(ctx, p.x, p.y, W, H, 9);
      ctx.fillStyle = c.surface;
      ctx.fill();
      ctx.strokeStyle = bad ? c.bad : c.borderStrong;
      ctx.lineWidth = bad ? 1.6 : 1;
      ctx.stroke();
      roundRect(ctx, p.x + 10, p.y + 10, 26, 26, 6);
      {
        const logo = "logo" in nd ? (nd.logo as Logo | undefined) : undefined;
        const avatar = !!logo && "image" in logo;
        const fullColour = !!logo && !("hex" in logo && logo.hex);
        const hex = logo && "hex" in logo && logo.hex ? `#${logo.hex}` : nd.color;
        const neutral = luminance(hex) < 0.04 || luminance(hex) > 0.8;
        ctx.fillStyle = fullColour ? "#fbfaf7" : neutral ? c.surface2 : rgba(hex, 0.12);
        ctx.fill();
        ctx.strokeStyle = fullColour ? "rgba(27,26,23,0.1)" : neutral ? c.borderStrong : rgba(hex, 0.35);
        ctx.lineWidth = 1;
        ctx.stroke();
        if (logo) {
          const img = logoImage(logo, neutral ? c.fg : hex);
          if (img.complete && img.naturalWidth) {
            if (avatar) {
              // Avatars are the whole tile: clip to its rounded square.
              ctx.save();
              roundRect(ctx, p.x + 10, p.y + 10, 26, 26, 6);
              ctx.clip();
              ctx.drawImage(img, p.x + 10, p.y + 10, 26, 26);
              ctx.restore();
            } else ctx.drawImage(img, p.x + 15, p.y + 15, 16, 16);
          }
        } else text(ctx, nd.mark, p.x + 23, p.y + 23, { size: nd.mark.length >= 3 ? 8.5 : 10, color: neutral ? c.fg : hex, align: "center", font: "sans", weight: 700 });
      }
      text(ctx, nd.label.length > 17 ? `${nd.label.slice(0, 16)}…` : nd.label, p.x + 44, p.y + 17, { size: 12.5, color: c.fg, font: "sans", weight: 600 });
      text(ctx, nd.product.length > 22 ? `${nd.product.slice(0, 21)}…` : nd.product, p.x + 44, p.y + 31, { size: 10, color: c.muted, font: "sans", weight: 400 });
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(p.x + W - 12, p.y + 15, 3.5, 0, Math.PI * 2);
      ctx.fill();
      if (source) {
        text(ctx, loss ? "BUFFER FULL · DROPPING" : `SENDING ${Math.round(at(R.traffic, i) / 1000)}k/s`, p.x + 10, p.y + H - 11, { size: 9, color: loss ? c.bad : c.subtle, spacing: 0.6 });
      } else {
        text(ctx, "LOAD", p.x + 10, p.y + H - 14, { size: 8.5, color: c.subtle, spacing: 0.6 });
        text(ctx, `${Math.round(load * 100)}%`, p.x + W - 10, p.y + H - 14, { size: 10.5, color: load >= 0.8 ? col : c.fg, align: "right", weight: 500 });
        roundRect(ctx, p.x + 10, p.y + H - 8, W - 20, 3, 1.5);
        ctx.fillStyle = c.surface3;
        ctx.fill();
        roundRect(ctx, p.x + 10, p.y + H - 8, (W - 20) * Math.min(1, Math.max(0.02, load)), 3, 1.5);
        ctx.fillStyle = load >= 0.8 ? col : c.edgeFlow;
        ctx.fill();
      }
      if (lag >= 5) {
        const label = `lag ${dur(lag)}`;
        const w = label.length * 6.3 + 14;
        roundRect(ctx, p.x + W - w + 4, p.y - 12, w, 19, 5);
        ctx.fillStyle = lag > 60 ? c.bad : c.warn;
        ctx.fill();
        text(ctx, label, p.x + W - w / 2 + 4, p.y - 2.5, { size: 10, color: "#ffffff", align: "center", weight: 600 });
      }
    }
    // Dropped events fall out of the full producer buffer.
    if (loss) {
      const p = POS.mobile_app;
      for (let k = 0; k < 7; k++) {
        const u = (ft * 0.9 + k / 7) % 1;
        ctx.globalAlpha = 1 - u;
        ctx.fillStyle = c.bad;
        ctx.beginPath();
        ctx.arc(p.x + 30 + k * 18, p.y + H + 8 + u * 60, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    // Instrument row: four big readouts across the bottom.
    const decision = at(R.decision, i);
    const worst = Math.max(...HERO.map((nd) => lagOf(nd.id)));
    const anySat = HERO.some((nd) => nd.id !== "mobile_app" && loadOf(nd.id) >= 1);
    const status = loss ? ["DROPPING DATA", c.bad] : anySat ? ["SATURATED", c.bad] : worst > 60 ? ["RECOVERING", c.warn] : worst > 5 ? ["CATCHING UP", c.warn] : ["NOMINAL", c.ok];
    const spike = t >= spikeStart && t < spikeEnd;
    const cells: Array<[string, string, string, string]> = [
      ["EVENTS / S", `${Math.round(at(R.traffic, i) / 1000)}k`, spike ? c.accent : c.fg, spike ? "traffic ×3" : "app traffic"],
      ["FRAUD DECISION · P99", dur(decision).replace(/^0 s$/, "<1 s"), decision > 2 ? c.bad : c.fg, "goal < 2 s"],
      ["WORST LAG", dur(worst).replace(/^0 s$/, "none"), worst > 60 ? c.bad : worst > 5 ? c.warn : c.fg, "oldest record waiting"],
      ["STATUS", status[0], status[1], "whole pipeline"],
    ];
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(16, 330);
    ctx.lineTo(1064, 330);
    ctx.stroke();
    cells.forEach(([label, value, color, sub], k) => {
      const x = 24 + k * 262;
      text(ctx, label, x, 360, { size: 10, color: c.subtle, spacing: 1 });
      text(ctx, value, x, 400, { size: k === 3 ? 26 : 38, color, font: "sans", weight: 600 });
      text(ctx, sub, x, 436, { size: 11, color: c.subtle });
      if (k) {
        ctx.strokeStyle = c.border;
        ctx.beginPath();
        ctx.moveTo(x - 14, 346);
        ctx.lineTo(x - 14, 446);
        ctx.stroke();
      }
    });
  };
}

/** Scroll-driven replay of a real Black Friday simulator run. */
export function FlightRecorder() {
  const section = useRef<HTMLElement>(null);
  const idx = useRef(0);
  const [i, setI] = useState(0);
  useEffect(() => {
    let raf = 0;
    const measure = () => {
      raf = 0;
      const el = section.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const span = Math.max(1, r.height - window.innerHeight);
      const p = Math.min(1, Math.max(0, -r.top / span));
      idx.current = p * (N - 1);
      setI(idx.current);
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
  const make = useMemo(() => () => makeCockpit(() => idx.current), []);
  const t = tAt(i);
  const day = t >= DAY ? 2 : 1;
  const log = R.events.filter((e) => e.t <= t).reverse();
  const decision = at(R.decision, i);
  const scoringLag = at(R.lag.fraud_scoring, i);
  const loss = t >= lossStart && t < lossEnd;
  const done = i >= N - 1.5;
  const x = (k: number) => (k / (N - 1)) * 1000;
  const tx = (sec: number) => ((sec - R.start) / (R.step * (N - 1))) * 1000;
  const trafficPath = R.traffic.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${(84 - (v / maxTraffic) * 70).toFixed(1)}`).join(" ");
  const lagPath = R.lag.fraud_scoring.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${(84 - (v / maxLag) * 70).toFixed(1)}`).join(" ");
  return (
    <section id="recorder" ref={section} className="relative border-t border-border" style={{ height: "380vh" }}>
      <div className="sticky top-16 flex h-[calc(100vh-4rem)] flex-col overflow-hidden bg-background">
        <div className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col px-4 pt-6 pb-4 sm:px-6 sm:pt-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 font-mono text-[11px] font-medium tracking-[0.08em] text-subtle uppercase">
                <span className="text-accent">04</span>
                <span className="h-px w-6 bg-border-strong" />
                Incident replay
              </div>
              <h2 className="mt-3 mb-0 text-[28px] leading-[1.05] font-semibold tracking-[-0.03em] sm:text-[38px]">Black Friday, minute by minute.</h2>
              <p className="mt-2 mb-0 max-w-[520px] text-[14px] leading-relaxed text-muted">A real simulator run of the fraud-detection reference architecture. Scroll to advance simulated time: the spike lasts two hours, the backlog takes until {R.result.caughtUp} to drain.</p>
            </div>
            <div className="text-right">
              <div className="font-mono text-[10.5px] tracking-[0.1em] text-subtle uppercase">
                Day {day} · {t >= spikeStart && t < spikeEnd ? <span className="text-accent">traffic ×3</span> : "simulated time"}
              </div>
              <div className={cn("font-mono text-[46px] leading-none font-medium tracking-[-0.02em] tabular sm:text-[64px]", loss ? "text-bad" : "text-foreground")}>{clock(t)}</div>
            </div>
          </div>

          <div className="mt-5 grid min-h-0 flex-1 gap-4 lg:grid-cols-[1fr_300px]">
            <div className="blueprint relative min-h-[180px] overflow-hidden rounded-[12px] border border-border bg-surface/60">
              <Scene make={make} width={SCENE.w} height={SCENE.h} className="absolute inset-0" label={`Fraud pipeline at ${clock(t)}`} warmup={0} />
            </div>
            <div className="hidden min-h-0 flex-col gap-3 lg:flex">
              <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[10px] border border-border bg-border">
                {[
                  ["Fraud decision p99 < 2 s", decision <= 2 ? `p99 ${dur(decision).replace("0 s", "<1 s")}` : `p99 ${dur(decision)}`, decision <= 2 ? "ok" : "bad"],
                  ["Events dropped", t < lossStart ? "none" : loss ? "dropping…" : `${R.result.lost} total`, t < lossStart ? "ok" : "bad"],
                  ["Fraud scoring lag", scoringLag < 5 ? "caught up" : dur(scoringLag), scoringLag < 5 ? "ok" : scoringLag > 60 ? "bad" : "warn"],
                ].map(([k, v, tone]) => (
                  <div key={k} className="flex items-center justify-between gap-3 bg-surface px-3.5 py-2.5">
                    <span className="text-[12.5px]">{k}</span>
                    <span className={cn("font-mono text-[12.5px] font-medium tabular", tone === "ok" && "text-ok", tone === "warn" && "text-warn", tone === "bad" && "text-bad")}>{v}</span>
                  </div>
                ))}
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-border bg-[#141412] text-[#e9e6dd]">
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 font-mono text-[10.5px] tracking-[0.08em] text-white/50 uppercase">
                  <span>Incident log</span>
                  <span className="flex items-center gap-1.5">
                    <span className="size-1.5 animate-pulse rounded-full bg-[#ff7a6e]" /> rec
                  </span>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed">
                  {log.length === 0 && <div className="text-white/45">{clock(t)} all quiet · traffic normal</div>}
                  {log.map((e) => (
                    <div key={e.t} className="animate-fade-up grid grid-cols-[42px_1fr] gap-2 py-0.5">
                      <span className="text-white/40">{clock(e.t)}</span>
                      <span className={e.severity === "critical" ? "text-[#ff7a6e]" : e.severity === "warning" ? "text-[#f2c14e]" : "text-[#8fd6a5]"}>{e.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 rounded-[10px] border border-border bg-surface px-3 pt-2 pb-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-4 font-mono text-[10px] tracking-[0.08em] text-subtle uppercase">
              <span>
                <span className="text-accent">━</span> app traffic &nbsp; <span className="text-bad">━</span> fraud scoring lag
              </span>
              <span className={done ? "" : "hidden sm:inline"}>{done ? `caught up ${R.result.caughtUp} · ${R.result.lost} events lost · worst decision ${R.result.decisionP99}` : "scroll to advance"}</span>
            </div>
            <svg viewBox="0 0 1000 96" preserveAspectRatio="none" className="mt-1 block h-[72px] w-full" aria-hidden>
              <rect x={tx(spikeStart)} y="0" width={tx(spikeEnd) - tx(spikeStart)} height="86" fill="color-mix(in srgb, var(--accent) 9%, transparent)" />
              <path d={`${trafficPath} L1000,84 L0,84 Z`} fill="color-mix(in srgb, var(--accent) 14%, transparent)" />
              <path d={trafficPath} fill="none" stroke="var(--accent)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
              <path d={lagPath} fill="none" stroke="var(--bad)" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
              {R.events.map((e) => (
                <rect key={e.t} x={tx(e.t) - 1} y="0" width="2" height="8" fill={e.severity === "critical" ? "var(--bad)" : "var(--ok)"} />
              ))}
              <line x1={x(i)} x2={x(i)} y1="0" y2="86" stroke="var(--foreground)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="relative h-4 font-mono text-[9.5px] text-subtle">
              {[12, 15, 18, 21, 24, 27, 30].map((h, k, all) => (
                <span key={h} className={cn("absolute", k === 0 ? "" : k === all.length - 1 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${(tx(h * 3600) / 1000) * 100}%` }}>
                  {String(h % 24).padStart(2, "0")}:00
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
