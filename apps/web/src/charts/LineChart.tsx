import { formatNumber, formatSimClock } from "@preflight/core";

export interface Series {
  name: string;
  values: number[];
  color: string;
  dashed?: boolean;
}

interface Props {
  t: number[];
  series: Series[];
  height?: number;
  yFormat?: (v: number) => string;
  threshold?: { value: number; label: string };
  cursor?: number | null;
  xFormat?: (v: number) => string;
  title?: string;
  onScrub?: (index: number) => void;
}

/** Dependency-free SVG line chart with a playback cursor and an SLO threshold line. */
export function LineChart({ t, series, height = 150, yFormat = formatNumber, threshold, cursor, xFormat = formatSimClock, title, onScrub }: Props) {
  const W = 600;
  const H = height;
  const pad = { l: 46, r: 10, t: title ? 18 : 8, b: 20 };
  const finite = series.flatMap((s) => s.values.filter((v) => Number.isFinite(v)));
  const max = Math.max(1e-9, ...finite, threshold?.value ?? 0) * 1.08;
  const n = t.length;
  if (n < 2) return <svg className="chart" viewBox={`0 0 ${W} ${H}`} />;
  const x = (i: number) => pad.l + (i / (n - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - (Math.min(v, max) / max) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const xt = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (n - 1)));
  return (
    <svg
      className="chart"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      style={{ height, cursor: onScrub ? "crosshair" : undefined }}
      onClick={(e) => {
        if (!onScrub) return;
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        const fx = ((e.clientX - r.left) / r.width) * W;
        onScrub(Math.max(0, Math.min(n - 1, Math.round(((fx - pad.l) / (W - pad.l - pad.r)) * (n - 1)))));
      }}
    >
      {title && (
        <text x={pad.l} y={11} style={{ fontSize: 11, fontWeight: 600 }}>
          {title}
        </text>
      )}
      <g className="grid">
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} />
            <text x={pad.l - 5} y={y(v) + 3} textAnchor="end">
              {yFormat(v)}
            </text>
          </g>
        ))}
        {xt.map((i, k) => (
          <text key={k} x={x(i)} y={H - 5} textAnchor={k === 0 ? "start" : k === xt.length - 1 ? "end" : "middle"}>
            {xFormat(t[i])}
          </text>
        ))}
      </g>
      {threshold && (
        <g>
          <line x1={pad.l} x2={W - pad.r} y1={y(threshold.value)} y2={y(threshold.value)} stroke="var(--bad)" strokeDasharray="5 4" strokeWidth={1.2} />
          <text x={W - pad.r} y={y(threshold.value) - 3} textAnchor="end" style={{ fill: "var(--bad)" }}>
            {threshold.label}
          </text>
        </g>
      )}
      {series.map((s) => {
        let d = "";
        s.values.forEach((v, i) => {
          if (!Number.isFinite(v)) return;
          d += `${d && Number.isFinite(s.values[i - 1]) ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        });
        return <path key={s.name} d={d} fill="none" stroke={s.color} strokeWidth={1.6} strokeDasharray={s.dashed ? "4 3" : undefined} vectorEffect="non-scaling-stroke" />;
      })}
      {cursor !== null && cursor !== undefined && cursor < n && <line x1={x(cursor)} x2={x(cursor)} y1={pad.t} y2={H - pad.b} stroke="var(--primary)" strokeWidth={1} />}
    </svg>
  );
}

export function Legend({ series }: { series: Series[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-muted">
      {series.map((s) => (
        <span key={s.name}>
          <span style={{ display: "inline-block", width: 10, height: 3, background: s.color, marginRight: 5, verticalAlign: "middle" }} />
          {s.name}
        </span>
      ))}
    </div>
  );
}
