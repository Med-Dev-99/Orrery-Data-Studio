import { memo } from "react";
import { Handle, Position, useStore as useFlowStore, type Node, type NodeProps } from "@xyflow/react";
import { formatDuration, formatNumber, formatPct, getComponentType, getPreset, type Family, type Health } from "@preflight/core";
import { ProductTile } from "../icons";
import { HEALTH_COLORS } from "../ui";
import { cn } from "../components/ui";
import { NODE_H, NODE_W } from "../layout";

export interface ComponentNodeData extends Record<string, unknown> {
  label: string;
  typeRef: string;
  /** Product name (preset) or behaviour model title. */
  product: string;
  family: Family;
  kind: string;
  ports: string[];
  health: Health;
  utilization: number;
  rate: number;
  latency?: number;
  lag?: number;
  extra?: string;
  findings: number;
  /** Runs on one of your servers. */
  hosted?: boolean;
  /** Nonce of the last fix applied to this component (flashes the card). */
  flash?: number;
  /** A simulation is being replayed. */
  replay?: boolean;
}

export type ComponentNodeT = Node<ComponentNodeData, "component">;

const HEALTH_LABEL: Record<Health, string> = { healthy: "Healthy", idle: "Idle", warning: "Near capacity", saturated: "Saturated", failed: "Down" };

function lagText(s: number): string {
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${Math.floor(s / 3600)}h${String(Math.round((s % 3600) / 60)).padStart(2, "0")}`;
}

/** Replay extras shared by both zoom levels: lag badge, saturation glow, fix flash. */
function Overlays({ data, far }: { data: ComponentNodeData; far?: boolean }) {
  const alarm = data.replay && (data.health === "saturated" || data.health === "failed");
  return (
    <>
      {alarm && <span className="pointer-events-none absolute -inset-[5px] rounded-[12px] border-2 border-bad/50 motion-safe:animate-[alarm_1.2s_ease-in-out_infinite]" aria-hidden />}
      {data.flash !== undefined && <span key={data.flash} className="pointer-events-none absolute -inset-[3px] rounded-[11px] border-2 border-ok motion-safe:animate-[fixflash_1.4s_ease-out_both]" aria-hidden />}
      {data.replay && data.lag !== undefined && data.lag >= 5 && (
        <span className={cn("absolute right-3 rounded-[4px] px-1.5 font-mono font-semibold text-white shadow-node", far ? "-top-4 py-0.5 text-[18px]" : "-top-2.5 text-[10px] leading-[18px]", data.lag > 60 ? "bg-bad" : "bg-warn")} title="Consumer lag at this moment of the replay">
          lag {lagText(data.lag)}
        </span>
      )}
    </>
  );
}

function Reading({ label, value, color, title }: { label: string; value: string; color?: string; title: string }) {
  return (
    <span className="grid min-w-0 leading-none" title={title}>
      <span className="font-mono text-[8.5px] tracking-wider text-subtle uppercase">{label}</span>
      <span className="mt-[3px] truncate font-mono text-[11px] text-foreground/90 tabular" style={color ? { color } : undefined}>
        {value}
      </span>
    </span>
  );
}

/** Below this zoom the card switches to a big label + load readout, so overviews stay readable (semantic zoom). */
export const FAR_ZOOM = 0.8;

function Ports({ data, isSource, isPool }: { data: ComponentNodeData; isSource: boolean; isPool: boolean }) {
  return (
    <>
      {!isSource && !isPool && <Handle type="target" position={Position.Left} id="in" title="Data in: drop a connection here" />}
      {!isPool && <Handle type="source" position={Position.Right} id="out" title="Data out: drag to another component, or into empty space to add one" />}
      {data.ports.includes("errors") && <Handle type="source" position={Position.Bottom} id="errors" className="port-errors" style={{ left: "70%" }} title="Failed records: connect to a dead-letter queue" />}
      {data.ports.includes("late") && <Handle type="source" position={Position.Bottom} id="late" className="port-late" style={{ left: "85%" }} title="Late data" />}
    </>
  );
}

function ComponentNodeImpl({ data, selected }: NodeProps<ComponentNodeT>) {
  const isPool = data.kind === "pool";
  const isSource = data.kind === "source";
  const color = HEALTH_COLORS[data.health];
  const pct = Math.min(1, data.utilization);
  const preset = getPreset(data.typeRef);
  const type = getComponentType(preset ? preset.type : data.typeRef);
  const hot = data.health === "warning" || data.health === "saturated" || data.health === "failed";
  const far = useFlowStore((s) => s.transform[2] < FAR_ZOOM);
  if (far) {
    return (
      <div
        className={cn("relative flex items-center gap-3 rounded-[10px] border-[3px] bg-surface px-3 shadow-node", selected ? "border-ring" : hot ? "" : "border-border-strong", isPool && "border-dashed")}
        style={{ width: NODE_W, height: NODE_H, borderColor: !selected && hot ? color : undefined }}
        title={`${data.label} · ${data.product}`}
      >
        <ProductTile preset={preset} type={type} size={40} />
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-[24px] leading-[1.02] font-semibold tracking-tight">{data.label}</div>
          {!isSource && !isPool && (
            <div className="mt-1 font-mono text-[19px] leading-none font-medium tabular" style={{ color: hot ? color : "var(--muted-foreground)" }}>
              {formatPct(data.utilization)}
            </div>
          )}
        </div>
        {data.findings > 0 && !data.replay && <span className="absolute -top-3 -right-3 flex h-7 min-w-7 items-center justify-center rounded-[6px] bg-bad px-1.5 font-mono text-[15px] font-bold text-white ring-2 ring-background">{data.findings}</span>}
        <Overlays data={data} far />
        <Ports data={data} isSource={isSource} isPool={isPool} />
      </div>
    );
  }
  return (
    <div
      className={cn(
        "group relative flex flex-col justify-between rounded-[8px] border bg-surface px-2.5 pt-2 pb-2 shadow-node transition-[border-color,box-shadow]",
        selected ? "border-ring ring-2 ring-ring/20" : "border-border-strong/70 hover:border-border-strong",
        data.health === "failed" && "border-bad/60",
        data.health === "saturated" && !selected && "border-bad/50",
        isPool && "border-dashed",
      )}
      style={{ width: NODE_W, height: NODE_H }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ProductTile preset={preset} type={type} size={28} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] leading-tight font-semibold">{data.label}</div>
          <div className="truncate text-[11px] leading-tight text-muted">{data.product}</div>
        </div>
        <span className="size-2 shrink-0 rounded-full" style={{ background: color, boxShadow: hot ? `0 0 0 3px color-mix(in srgb, ${color} 22%, transparent)` : undefined }} title={HEALTH_LABEL[data.health]} />
      </div>
      <Overlays data={data} />
      {data.findings > 0 && !data.replay && (
        <span className="absolute -top-2 -right-2 flex h-4.5 min-w-4.5 items-center justify-center rounded-[4px] bg-bad px-1 font-mono text-[10px] font-bold text-white ring-2 ring-background" title={`${data.findings} serious review finding(s): see the Review tab`}>
          {data.findings}
        </span>
      )}
      {isPool ? (
        <div className="truncate text-[11px] text-muted">{data.extra ?? "Shared resource"}</div>
      ) : (
        <div className="grid gap-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            <Reading label={isSource ? "out" : "in"} value={`${formatNumber(data.rate)}/s`} title={isSource ? "Records per second emitted at peak" : "Records per second arriving at peak"} />
            {data.lag !== undefined && data.lag > 1 ? (
              <Reading label="lag" value={formatDuration(data.lag)} color={color} title="Consumer lag: age of the oldest unprocessed record" />
            ) : data.latency !== undefined && data.latency > 0 ? (
              <Reading label="p99" value={formatDuration(data.latency)} title="p99 latency through this component" />
            ) : (
              <span />
            )}
            {!isSource ? <Reading label="util" value={formatPct(data.utilization)} color={hot ? color : undefined} title="Utilization: share of capacity in use (at peak, or at the replay time)" /> : <span />}
          </div>
          {!isSource && (
            <div className="h-[3px] overflow-hidden rounded-full bg-surface-3">
              <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(2, pct * 100)}%`, background: hot ? color : "var(--edge-flow)" }} />
            </div>
          )}
        </div>
      )}
      <Ports data={data} isSource={isSource} isPool={isPool} />
    </div>
  );
}

export const ComponentNode = memo(ComponentNodeImpl);
