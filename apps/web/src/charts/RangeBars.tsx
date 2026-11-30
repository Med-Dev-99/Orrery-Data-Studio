interface Row {
  label: string;
  p10: number;
  p50: number;
  p90: number;
}

/** Horizontal p10–p90 range bars with a p50 tick (cost uncertainty per component). */
export function RangeBars({ rows, format }: { rows: Row[]; format: (v: number) => string }) {
  const max = Math.max(1e-9, ...rows.map((r) => r.p90));
  return (
    <div style={{ display: "grid", gap: 5 }}>
      {rows.map((r) => (
        <div key={r.label} style={{ display: "grid", gridTemplateColumns: "130px 1fr 150px", alignItems: "center", gap: 8, fontSize: 12 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--muted-foreground)" }}>{r.label}</span>
          <div style={{ position: "relative", height: 10, background: "var(--surface-3)", borderRadius: 5 }}>
            <div style={{ position: "absolute", left: `${(r.p10 / max) * 100}%`, width: `${Math.max(0.6, ((r.p90 - r.p10) / max) * 100)}%`, top: 0, bottom: 0, borderRadius: 5, background: "color-mix(in srgb, var(--foreground) 55%, transparent)" }} />
            <div style={{ position: "absolute", left: `${(r.p50 / max) * 100}%`, width: 2, top: -2, bottom: -2, background: "var(--primary)" }} />
          </div>
          <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--muted-foreground)" }}>
            {format(r.p50)} <span className="text-subtle">({format(r.p10)}–{format(r.p90)})</span>
          </span>
        </div>
      ))}
    </div>
  );
}
