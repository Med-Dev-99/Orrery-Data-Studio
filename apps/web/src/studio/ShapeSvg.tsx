import { NODE_H, NODE_W } from "../dims";
export interface PreviewShape {
  boxes: Array<{ id: string; x: number; y: number; color: string }>;
  frames: Array<{ id: string; x: number; y: number; w: number; h: number }>;
  edges: string[];
  vb: string;
}

/** Renders a PreviewShape. No catalog import, so the landing page can use it with pre-computed shapes. */
export function ShapeSvg({ shape, className, accentFlows = false }: { shape?: PreviewShape; className?: string; accentFlows?: boolean }) {
  if (!shape) {
    return (
      <svg className={className} viewBox="0 0 400 220" preserveAspectRatio="xMidYMid meet" aria-hidden>
        <rect x="150" y="80" width="100" height="56" rx="8" fill="none" stroke="var(--border-strong)" strokeWidth="2" strokeDasharray="6 6" />
        <path d="M200 96 v24 M188 108 h24" stroke="var(--subtle-foreground)" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className={className} viewBox={shape.vb} preserveAspectRatio="xMidYMid meet" aria-hidden>
      {shape.frames.map((f) => (
        <rect key={f.id} x={f.x} y={f.y} width={f.w} height={f.h} rx="14" fill="var(--host-bg)" stroke="var(--host-border)" strokeWidth="3" strokeDasharray="10 8" />
      ))}
      {shape.edges.map((d, i) => (
        <path key={i} className="flow-edge" d={d} fill="none" stroke={accentFlows ? "var(--accent)" : "var(--edge)"} strokeWidth="4" opacity={accentFlows ? 0.75 : 1} />
      ))}
      {shape.boxes.map((b) => (
        <g key={b.id}>
          <rect x={b.x} y={b.y} width={NODE_W} height={NODE_H} rx="10" fill="var(--surface)" stroke="var(--border-strong)" strokeWidth="3" />
          <rect x={b.x + 14} y={b.y + 14} width="30" height="30" rx="7" fill={b.color} />
          <rect x={b.x + 56} y={b.y + 18} width={NODE_W * 0.5} height="9" rx="4" fill="var(--foreground)" opacity="0.55" />
          <rect x={b.x + 56} y={b.y + 33} width={NODE_W * 0.32} height="7" rx="3.5" fill="var(--subtle-foreground)" opacity="0.6" />
          <rect x={b.x + 14} y={b.y + NODE_H - 18} width={NODE_W - 28} height="5" rx="2.5" fill="var(--surface-3)" />
        </g>
      ))}
    </svg>
  );
}
