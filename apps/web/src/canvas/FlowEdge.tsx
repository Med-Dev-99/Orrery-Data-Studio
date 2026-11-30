import { memo } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore as useFlowStore, type Edge, type EdgeProps } from "@xyflow/react";
import { formatNumber, type Health } from "@preflight/core";
import { HEALTH_COLORS } from "../ui";
import { FAR_ZOOM } from "./ComponentNode";

export interface FlowEdgeData extends Record<string, unknown> {
  rate: number;
  health: Health;
  port: string;
  label?: string;
  animate: boolean;
  /** How the flow travels between servers (public internet flows count against the traffic quota). */
  network?: string;
}

export type FlowEdgeT = Edge<FlowEdgeData, "flow">;

function FlowEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected, markerEnd }: EdgeProps<FlowEdgeT>) {
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.35 });
  const rate = data?.rate ?? 0;
  const health = data?.health ?? "healthy";
  // Zoomed out: drop the rate labels (unreadable clutter) and draw thicker lines.
  const far = useFlowStore((s) => s.transform[2] < FAR_ZOOM);
  const alarm = health === "warning" || health === "saturated" || health === "failed";
  // Neutral by default; colour only carries meaning (unhealthy target, error or late-data routes).
  const color = data?.port === "errors" ? "var(--bad)" : data?.port === "late" ? "var(--warn)" : alarm ? HEALTH_COLORS[health] : data?.network === "public" ? "var(--edge-public, var(--edge))" : "var(--edge)";
  const particle = data?.port !== "out" || alarm ? color : "var(--edge-flow)";
  const width = Math.max(1.25, Math.min(4.5, 0.75 + Math.log10(rate + 1) * 0.7)) * (far ? 1.8 : 1);
  const particles = rate <= 0 || !data?.animate ? 0 : Math.max(1, Math.min(5, Math.round(Math.log10(rate + 1))));
  const dur = Math.max(0.9, Math.min(4, 6 / Math.log10(rate + 10)));
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={{ stroke: selected ? "var(--ring)" : color, strokeWidth: selected ? width + 1 : width, opacity: rate > 0 ? 1 : 0.45, strokeDasharray: data?.port !== "out" ? "5 4" : undefined }} />
      {Array.from({ length: particles }, (_, i) => (
        <circle key={i} r={Math.min(3.2, 1.5 + width * 0.3)} fill={particle} opacity={0.9}>
          <animateMotion dur={`${dur}s`} repeatCount="indefinite" begin={`-${((i * dur) / particles).toFixed(2)}s`} path={path} />
        </circle>
      ))}
      {rate > 0 && !far && (
        <EdgeLabelRenderer>
          <div className="pointer-events-none absolute rounded border border-border bg-surface/90 px-1.5 py-px font-mono text-[10px] text-muted tabular shadow-xs" style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}>
            {formatNumber(rate)}/s{data?.label ? ` · ${data.label}` : ""}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const FlowEdge = memo(FlowEdgeImpl);

function UsesEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const [path] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return <BaseEdge id={id} path={path} style={{ stroke: "var(--edge-uses)", strokeWidth: 1.2, strokeDasharray: "2 5" }} />;
}

export const UsesEdge = memo(UsesEdgeImpl);
