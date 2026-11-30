import { memo } from "react";
import { useStore as useFlowStore, type Node, type NodeProps } from "@xyflow/react";
import { Cpu, HardDrive, MemoryStick, Network, Server } from "lucide-react";
import { formatNumber, getComponentType, getPreset, type Health } from "@preflight/core";
import { ProductTile } from "../icons";
import { HEALTH_COLORS } from "../ui";
import { cn } from "../components/ui";
import { HOST_HEADER } from "../layout";
import { FAR_ZOOM } from "./ComponentNode";

export interface Gauge {
  used: number;
  total: number;
  unit: string;
}

export interface HostNodeData extends Record<string, unknown> {
  label: string;
  typeRef: string;
  plan: string;
  monthly: string;
  health: Health;
  cpu: Gauge;
  mem: Gauge;
  disk: Gauge;
  traffic?: Gauge;
  residents: number;
  note?: string;
  width: number;
  height: number;
  /** A component is being dragged over this server. */
  dropTarget?: boolean;
}

export type HostNodeT = Node<HostNodeData, "host">;

function Bar({ icon: Icon, g, title }: { icon: typeof Cpu; g: Gauge; title: string }) {
  const r = g.total > 0 ? g.used / g.total : 0;
  const color = r >= 1 ? "var(--bad)" : r >= 0.8 ? "var(--warn)" : "var(--ok)";
  return (
    <div className="flex min-w-0 items-center gap-1.5" title={`${title}: ${formatNumber(g.used)} of ${Number.isFinite(g.total) ? formatNumber(g.total) : "∞"} ${g.unit}`}>
      <Icon size={11} className="shrink-0 text-subtle" />
      <div className="h-[5px] min-w-6 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full" style={{ width: `${Math.max(3, Math.min(100, r * 100))}%`, background: color }} />
      </div>
      <span className={cn("shrink-0 font-mono text-[10px] tabular", r >= 1 ? "text-bad" : "text-muted")}>{Number.isFinite(g.total) ? `${Math.round(r * 100)}%` : "-"}</span>
    </div>
  );
}

function HostNodeImpl({ data, selected }: NodeProps<HostNodeT>) {
  const preset = getPreset(data.typeRef);
  const type = getComponentType(preset ? preset.type : data.typeRef);
  const color = HEALTH_COLORS[data.health];
  const bad = data.health === "saturated" || data.health === "failed";
  const far = useFlowStore((s) => s.transform[2] < FAR_ZOOM);
  if (far) {
    return (
      <div
        className={cn("relative rounded-xl border-[3px] border-dashed", selected ? "border-ring" : bad ? "border-bad/60" : data.health === "warning" ? "border-warn/60" : "border-[var(--host-border)]", data.dropTarget && "border-primary")}
        style={{ width: data.width, height: data.height, background: "var(--host-bg)" }}
      >
        <div className="flex items-center gap-3 px-4" style={{ height: HOST_HEADER }}>
          <Server size={26} className="shrink-0 text-muted" />
          <span className="truncate text-[26px] font-semibold tracking-tight">{data.label}</span>
          <span className="size-3.5 shrink-0 rounded-full" style={{ background: color }} />
          {data.width >= 420 && <span className="ml-auto shrink-0 font-mono text-[20px] text-muted tabular">{data.monthly}/mo</span>}
        </div>
      </div>
    );
  }
  return (
    <div
      className={cn(
        "relative rounded-xl border-[1.5px] transition-colors",
        selected ? "border-ring" : bad ? "border-bad/55" : data.health === "warning" ? "border-warn/55" : "border-[var(--host-border)]",
        data.dropTarget && "border-primary bg-primary/5",
      )}
      style={{ width: data.width, height: data.height, background: data.dropTarget ? undefined : "var(--host-bg)" }}
    >
      <div className="flex items-start gap-2.5 rounded-t-[11px] border-b border-[var(--host-border)] bg-surface/80 px-3 pt-2 pb-2 backdrop-blur-[1px]" style={{ height: HOST_HEADER }}>
        <ProductTile preset={preset} type={type} size={26} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Server size={12} className="shrink-0 text-subtle" />
            <span className="truncate text-[12.5px] font-semibold">{data.label}</span>
            <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
            <span className="ml-auto shrink-0 font-mono text-[11px] text-muted tabular">{data.monthly}/mo</span>
          </div>
          <div className="truncate text-[11px] text-muted">
            {data.plan} · {data.residents} resident{data.residents === 1 ? "" : "s"}
            {data.note ? <span className="text-warn"> · {data.note}</span> : null}
          </div>
          <div className="mt-1 grid grid-cols-4 gap-2.5">
            <Bar icon={Cpu} g={data.cpu} title="CPU at peak" />
            <Bar icon={MemoryStick} g={data.mem} title="Memory reserved" />
            <Bar icon={HardDrive} g={data.disk} title="Disk used" />
            {data.traffic ? <Bar icon={Network} g={data.traffic} title="Outbound traffic / month" /> : <span />}
          </div>
        </div>
      </div>
      {data.residents === 0 && <div className="absolute inset-x-0 bottom-3 text-center text-[11px] text-subtle">Drop self-hosted components here</div>}
    </div>
  );
}

export const HostNode = memo(HostNodeImpl);
