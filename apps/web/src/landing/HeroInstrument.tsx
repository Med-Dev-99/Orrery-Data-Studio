import { useEffect, useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import facts from "./facts.json";
import { logoFill, logoTileStyle } from "../color";
import { landingImageUrl, landingTileStyle, type LandingLogo } from "./LogoSvg";
import { cn } from "../components/ui";

type Mode = "paper" | "normal" | "peak";

/** Three acts: the quick estimate, then the same day and Black Friday flown minute by minute. */
const MODES: Array<{ id: Mode; label: string; sub: string }> = [
  { id: "paper", label: "Analytic", sub: "estimate" },
  { id: "normal", label: "Normal day", sub: "simulated" },
  { id: "peak", label: "Black Friday", sub: "simulated" },
];

const W = 172;
const H = 66;
/** Hand-placed positions for the hero diagram (canvas units, viewBox 1080 × 300). */
const POS: Record<string, { x: number; y: number }> = {
  mobile_app: { x: 16, y: 40 },
  ingest_api: { x: 230, y: 40 },
  payments: { x: 444, y: 40 },
  fraud_scoring: { x: 658, y: 40 },
  fraud_alerts: { x: 872, y: 40 },
  lake_writer: { x: 658, y: 186 },
  lakehouse: { x: 872, y: 186 },
};

function health(rho: number): "ok" | "warn" | "bad" | "idle" {
  if (rho <= 0) return "idle";
  if (rho >= 1) return "bad";
  if (rho >= 0.8) return "warn";
  return "ok";
}

const HEALTH_VAR = { ok: "var(--ok)", warn: "var(--warn)", bad: "var(--bad)", idle: "var(--idle)" };

function clip(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function edgePath(a: string, b: string) {
  const s = POS[a];
  const t = POS[b];
  const sx = s.x + W;
  const sy = s.y + H / 2;
  const tx = t.x;
  const ty = t.y + H / 2;
  const dx = Math.max(30, (tx - sx) * 0.5);
  return `M${sx},${sy} C${sx + dx},${sy} ${tx - dx},${ty} ${tx},${ty}`;
}

/** Area path for a day of traffic, drawn in the empty lower-left of the diagram. */
function trafficPath(values: number[], max: number, box: { x: number; y: number; w: number; h: number }, close: boolean) {
  const pts = values.map((v, i) => [box.x + (i / (values.length - 1)) * box.w, box.y + box.h - (v / max) * box.h] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return close ? `${line} L${box.x + box.w},${box.y + box.h} L${box.x},${box.y + box.h} Z` : line;
}

const CHART = { x: 26, y: 170, w: 560, h: 96 };
/** First sample where the Black Friday curve leaves the normal one. */
const SPIKE_AT = Math.max(0, facts.fraud.traffic.peak.findIndex((v, i) => v > facts.fraud.traffic.normal[i] * 1.2));

/** The hero visual: the real fraud-detection template, on a normal day and on Black Friday (numbers from facts.json). */
export function HeroInstrument() {
  const [mode, setMode] = useState<Mode>("paper");
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => setMode((m) => MODES[(MODES.findIndex((x) => x.id === m) + 1) % MODES.length].id), 5600);
    return () => clearInterval(t);
  }, [auto]);
  const sc = mode === "paper" ? facts.fraud.normal : mode === "normal" ? facts.fraud.sim.normal : facts.fraud.sim.peak;
  const load = sc.load as Record<string, number>;
  const lags = mode === "paper" ? undefined : (facts.fraud.sim[mode === "normal" ? "normal" : "peak"].lag as Record<string, string>);
  const simulated = mode !== "paper";
  const pick = (m: Mode) => {
    setAuto(false);
    setMode(m);
  };
  const busy = mode === "peak";
  return (
    <div className="overflow-hidden rounded-[14px] border border-border bg-surface shadow-[0_40px_80px_-40px_rgb(27_26_23/0.35)]">
      {/* header strip */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2.5">
          <span className="flex gap-1" aria-hidden>
            <span className="size-2.5 rounded-full bg-border-strong" />
            <span className="size-2.5 rounded-full bg-border-strong" />
            <span className="size-2.5 rounded-full bg-border-strong" />
          </span>
          <span className="font-mono text-[11.5px] text-muted">realtime-fraud.yaml</span>
        </div>
        <div className="flex rounded-[7px] border border-border bg-surface-2 p-0.5" role="tablist" aria-label="Scenario">
          {MODES.map((m) => (
            <button
              key={m.id}
              role="tab"
              aria-selected={mode === m.id}
              onClick={() => pick(m.id)}
              className={cn("grid h-9 rounded-[5px] px-3 text-left leading-none transition-colors focus-ring", mode === m.id ? (m.id === "peak" ? "bg-accent text-accent-foreground" : "bg-foreground text-background") : "text-muted hover:text-foreground")}
            >
              <span className="text-[12px] font-medium">{m.label}</span>
              <span className="mt-0.5 font-mono text-[9px] tracking-[0.08em] uppercase opacity-60">{m.sub}</span>
            </button>
          ))}
        </div>
        <dl className="ml-auto grid grid-cols-3 gap-x-6 gap-y-1">
          {[
            ["Cost / month", sc.cost, undefined],
            ["Peak util.", sc.busiest, health(sc.busiestRho)],
            ["SLOs met", `${sc.goalsPassed}/${sc.goalsTotal}`, sc.goalsPassed === sc.goalsTotal ? "ok" : "bad"],
          ].map(([label, value, tone]) => (
            <div key={label} className="min-w-0">
              <dt className="eyebrow !text-[9.5px]">{label}</dt>
              <dd className="m-0 font-mono text-[17px] font-medium tabular transition-colors" style={{ color: tone ? HEALTH_VAR[tone as keyof typeof HEALTH_VAR] : undefined }}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      {/* diagram */}
      <div className="blueprint overflow-x-auto bg-background/60">
        <svg viewBox="0 0 1080 300" className="block w-full min-w-[760px]" role="img" aria-label={`Fraud detection pipeline on a ${sc.title.toLowerCase()}: busiest part ${sc.busiest}, ${sc.goalsPassed} of ${sc.goalsTotal} goals met`}>
          <g aria-hidden>
            <text x={CHART.x} y={CHART.y - 12} fontSize="9" fontFamily="var(--font-mono)" letterSpacing="0.08em" fill="var(--subtle-foreground)">
              APP TRAFFIC OVER THE DAY
            </text>
            <line x1={CHART.x} x2={CHART.x + CHART.w} y1={CHART.y + CHART.h} y2={CHART.y + CHART.h} stroke="var(--border-strong)" />
            {[0, 6, 12, 18, 24].map((hh) => (
              <text key={hh} x={CHART.x + (hh / 24) * CHART.w} y={CHART.y + CHART.h + 14} textAnchor={hh === 0 ? "start" : hh === 24 ? "end" : "middle"} fontSize="9" fontFamily="var(--font-mono)" fill="var(--subtle-foreground)">
                {String(hh).padStart(2, "0")}:00
              </text>
            ))}
            {(() => {
              const max = Math.max(...facts.fraud.traffic.peak);
              const vals = busy ? facts.fraud.traffic.peak : facts.fraud.traffic.normal;
              const color = busy ? "var(--accent)" : "var(--edge-flow)";
              return (
                <>
                  {busy && <path d={trafficPath(facts.fraud.traffic.normal, max, CHART, false)} fill="none" stroke="var(--edge)" strokeDasharray="3 3" />}
                  <path d={trafficPath(vals, max, CHART, true)} fill={`color-mix(in srgb, ${color} 12%, transparent)`} />
                  <path d={trafficPath(vals, max, CHART, false)} fill="none" stroke={color} strokeWidth="1.8" />
                  {busy && (
                    <text x={CHART.x + (SPIKE_AT / (facts.fraud.traffic.peak.length - 1)) * CHART.w - 6} y={CHART.y + 8} textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--accent)">
                      {facts.fraud.traffic.spike.toUpperCase()}
                    </text>
                  )}
                </>
              );
            })()}
          </g>
          {facts.fraud.flows.map(([a, b]) => {
            const d = edgePath(a, b);
            const h = health(load[b] ?? 0);
            const hot = h === "bad" || h === "warn";
            const stroke = hot ? HEALTH_VAR[h] : "var(--edge)";
            const n = busy ? 4 : 2;
            const dur = busy ? 1.5 : 2.6;
            return (
              <g key={`${a}-${b}-${mode}`}>
                <path d={d} fill="none" stroke={stroke} strokeWidth={busy ? 2.6 : 1.8} style={{ transition: "stroke 400ms" }} />
                {Array.from({ length: n }, (_, i) => (
                  <circle key={i} r={busy ? 3.2 : 2.6} fill={hot ? stroke : "var(--edge-flow)"}>
                    <animateMotion dur={`${dur}s`} repeatCount="indefinite" begin={`-${((i * dur) / n).toFixed(2)}s`} path={d} />
                  </circle>
                ))}
              </g>
            );
          })}
          {facts.fraud.nodes.map((nd) => {
            const p = POS[nd.id];
            if (!p) return null;
            const rho = load[nd.id] ?? 0;
            const h = health(rho);
            const source = nd.id === "mobile_app";
            const color = HEALTH_VAR[h];
            return (
              <g key={nd.id} transform={`translate(${p.x},${p.y})`}>
                <rect width={W} height={H} rx="9" fill="var(--surface)" stroke={h === "bad" ? "var(--bad)" : "var(--border-strong)"} strokeWidth={h === "bad" ? 1.6 : 1} style={{ transition: "stroke 400ms" }} />
                {h === "bad" && <rect x="-4" y="-4" width={W + 8} height={H + 8} rx="12" fill="none" stroke="var(--bad)" strokeOpacity="0.25" strokeWidth="4" />}
                {nd.logo && "image" in nd.logo ? (
                  <>
                    <clipPath id={`tile-${nd.id}`}>
                      <rect x="10.5" y="10.5" width="25" height="25" rx="6" />
                    </clipPath>
                    <image x="10.5" y="10.5" width="25" height="25" href={landingImageUrl(nd.logo.image as string)} clipPath={`url(#tile-${nd.id})`} preserveAspectRatio="xMidYMid slice" />
                    <rect x="10.5" y="10.5" width="25" height="25" rx="6" fill="none" style={{ stroke: landingTileStyle(nd.logo as LandingLogo).borderColor }} />
                  </>
                ) : nd.logo && "body" in nd.logo ? (
                  <>
                    <rect x="10.5" y="10.5" width="25" height="25" rx="6" style={{ fill: landingTileStyle(nd.logo as LandingLogo).background, stroke: landingTileStyle(nd.logo as LandingLogo).borderColor }} />
                    <svg x="15" y="15" width="16" height="16" viewBox={nd.logo.viewBox as string} fill={"hex" in nd.logo && nd.logo.hex ? logoFill(nd.logo.hex as string) : undefined} dangerouslySetInnerHTML={{ __html: nd.logo.body as string }} />
                  </>
                ) : (
                  <>
                    <rect x="10.5" y="10.5" width="25" height="25" rx="6" style={{ fill: logoTileStyle(nd.color).background, stroke: logoTileStyle(nd.color).borderColor }} />
                    <text x="23" y="27" textAnchor="middle" fontSize={nd.mark.length >= 3 ? 8.5 : 10} fontWeight="700" style={{ fill: logoFill(nd.color) }} fontFamily="var(--font-sans)">
                      {nd.mark}
                    </text>
                  </>
                )}
                <text x="44" y="21" fontSize="12.5" fontWeight="600" fill="var(--foreground)" fontFamily="var(--font-sans)">
                  {clip(nd.label, 17)}
                </text>
                <text x="44" y="34" fontSize="10" fill="var(--muted-foreground)" fontFamily="var(--font-sans)">
                  {clip(nd.product, 22)}
                </text>
                <circle cx={W - 12} cy="15" r="3.5" fill={color} style={{ transition: "fill 400ms" }} />
                {source ? (
                  <text x="10" y={H - 10} fontSize="9" fill="var(--subtle-foreground)" fontFamily="var(--font-mono)" letterSpacing="0.06em">
                    SOURCE
                  </text>
                ) : (
                  <>
                    <text x="10" y={H - 12} fontSize="8.5" fill="var(--subtle-foreground)" fontFamily="var(--font-mono)" letterSpacing="0.06em">
                      {simulated ? "PEAK UTIL" : "UTIL"}
                    </text>
                    <text x={W - 10} y={H - 12} textAnchor="end" fontSize="10.5" fill={h === "ok" ? "var(--foreground)" : color} fontFamily="var(--font-mono)" fontWeight="500">
                      {Math.round(rho * 100)}%
                    </text>
                    <rect x="10" y={H - 8} width={W - 20} height="3" rx="1.5" fill="var(--surface-3)" />
                    <rect x="10" y={H - 8} width={(W - 20) * Math.min(1, Math.max(0.02, rho))} height="3" rx="1.5" fill={h === "ok" || h === "idle" ? "var(--edge-flow)" : color} style={{ transition: "width 500ms cubic-bezier(.2,.7,.2,1), fill 400ms" }} />
                  </>
                )}
                {lags && lags[nd.id] && lags[nd.id] !== "0s" && (
                  <g transform={`translate(${W - 4}, -9)`}>
                    <g style={{ animation: "fade-up 300ms both" }}>
                    <rect x={-(lags[nd.id].length * 6.2 + 34)} y="-9" width={lags[nd.id].length * 6.2 + 34} height="18" rx="4" fill={/[hm]/.test(lags[nd.id]) ? "var(--bad)" : "var(--warn)"} />
                    <text x="-6" y="4" textAnchor="end" fontSize="10" fontWeight="600" fill="#fff" fontFamily="var(--font-mono)">
                      lag {lags[nd.id]}
                    </text>
                    </g>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* verdict */}
      <div className="grid gap-4 border-t border-border px-4 py-4 sm:px-5 md:grid-cols-[1.2fr_1fr]">
        <ul className="m-0 grid list-none gap-1.5 p-0 sm:grid-cols-2">
          {sc.goals.map((g) => (
            <li key={g.name} className="flex items-center gap-2 text-[13px]">
              {g.pass ? <CircleCheck size={15} className="shrink-0 text-ok" /> : <CircleX size={15} className="shrink-0 text-bad" />}
              <span className={g.pass ? "text-foreground" : "text-bad"}>{g.label}</span>
            </li>
          ))}
        </ul>
        <p className="m-0 text-[13px] leading-relaxed text-muted">
          {mode === "paper" ? (
            <>
              <b className="font-semibold text-foreground">Analytically, it fits.</b> At the evening peak {facts.fraud.normal.bottleneck.toLowerCase()} runs at {facts.fraud.normal.busiest} utilization and every SLO is met, for {facts.fraud.normal.cost} a month. A capacity spreadsheet would sign off here.
            </>
          ) : mode === "normal" ? (
            <>
              <b className="font-semibold text-warn">Simulated, it doesn't.</b> Arrivals are bursty: {facts.fraud.sim.normal.bottleneck.toLowerCase()} briefly receives {facts.fraud.sim.normal.busiest} of its capacity and p99 decision latency reaches {facts.fraud.sim.normal.decisionP99} against a 2 s SLO.
            </>
          ) : (
            <>
              <b className="font-semibold text-bad">Black Friday breaks it.</b> Traffic triples at {facts.fraud.traffic.spike.split(" ")[0]}: consumer lag on the payments topic reaches {facts.fraud.sim.peak.lag.payments} and {facts.fraud.sim.peak.lost} of {facts.fraud.sim.peak.produced} events are dropped.
            </>
          )}
        </p>
      </div>
    </div>
  );
}
