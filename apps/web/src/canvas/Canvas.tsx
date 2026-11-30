import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyNodeChanges, Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, useReactFlow, type Connection, type Edge, type FinalConnectionState, type Node, type NodeChange } from "@xyflow/react";
import { FilePlus2, LayoutGrid, Maximize, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus, Redo2, StickyNote, Undo2, Upload } from "lucide-react";
import { toast } from "sonner";
import { flowNetwork, formatMoney, getPreset, profileOf, str, type Health } from "@preflight/core";
import { useStore } from "../store";
import { useTheme } from "../theme";
import { FAMILY_COLORS, HEALTH_COLORS, healthOfRho } from "../ui";
import { Button, InfoTip, Kbd, Tip } from "../components/ui";
import { HOST_EMPTY, HOST_HEADER, HOST_PAD, NODE_H, NODE_W } from "../layout";
import { ComponentNode, type ComponentNodeT } from "./ComponentNode";
import { HostNode, type HostNodeT } from "./HostNode";
import { NoteNode, type NoteNodeT } from "./NoteNode";
import { FlowEdge, UsesEdge, type FlowEdgeT } from "./FlowEdge";
import { POPULAR, QuickAdd } from "../studio/QuickAdd";
import { ReplayHud } from "../studio/ReplayHud";
import { libraryItems, type LibraryItem } from "../Palette";
import { ProductTile } from "../icons";
import { Scene } from "../landing/anim";
import { makeStreamField } from "../landing/scenes";

const nodeTypes = { component: ComponentNode, host: HostNode, note: NoteNode };
const edgeTypes = { flow: FlowEdge, uses: UsesEdge };

type AnyNode = ComponentNodeT | HostNodeT | NoteNodeT;

function edgeColor(port: string, health: Health): string {
  if (port === "errors") return "var(--bad)";
  if (port === "late") return "var(--warn)";
  return health === "warning" || health === "saturated" || health === "failed" ? HEALTH_COLORS[health] : "var(--edge)";
}

interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function Canvas() {
  const spec = useStore((s) => s.spec);
  const arch = useStore((s) => s.arch);
  const analysis = useStore((s) => s.analysis);
  const sim = useStore((s) => s.sim);
  const playback = useStore((s) => s.playback);
  const selected = useStore((s) => s.selected);
  const fitNonce = useStore((s) => s.fitNonce);
  const flash = useStore((s) => s.flash);
  const theme = useTheme();
  const st = useStore.getState();
  const rf = useReactFlow();
  const [nodes, setNodes] = useState<AnyNode[]>([]);
  const [dropTarget, setDropTarget] = useState<string | undefined>();
  const frames = useRef(new Map<string, Frame>());
  const mainRef = useRef<HTMLElement>(null);
  const [bounds, setBounds] = useState({ width: 800, height: 600 });
  const empty = Object.keys(spec.components).length === 0;
  const libraryOpen = useStore((s) => s.libraryOpen);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  /** Last pointer position over the canvas, in canvas coordinates (where N puts a note). */
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const noteCount = Object.keys(spec.notes ?? {}).length;

  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBounds({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Canvas point at the middle of the visible area (where toolbar actions put new things). */
  const viewCenter = useCallback(() => {
    const r = mainRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }, [rf]);

  const openQuickAddAtCenter = useCallback(() => {
    const r = mainRef.current?.getBoundingClientRect();
    if (!r) return;
    const flow = viewCenter();
    st.openQuickAdd({ screen: { x: r.width / 2 - 180, y: Math.max(16, r.height / 2 - 160) }, flow });
  }, [st, viewCenter]);

  /** New note under the pointer when it is on the canvas, otherwise in the middle of the view. */
  const addNoteAtCenter = useCallback(
    (atPointer = true) => {
      const p = atPointer && pointer.current ? pointer.current : viewCenter();
      st.addNote({ x: p.x - 20, y: p.y - 20 });
    },
    [st, viewCenter],
  );

  useEffect(() => {
    const q = () => openQuickAddAtCenter();
    const n = () => addNoteAtCenter(true);
    window.addEventListener("preflight:quick-add", q);
    window.addEventListener("preflight:add-note", n);
    return () => {
      window.removeEventListener("preflight:quick-add", q);
      window.removeEventListener("preflight:add-note", n);
    };
  }, [openQuickAddAtCenter, addNoteAtCenter]);

  useEffect(() => {
    if (fitNonce === 0) return;
    const t = setTimeout(() => void rf.fitView({ padding: 0.12, maxZoom: 1, duration: 250 }), 80);
    return () => clearTimeout(t);
  }, [fitNonce, rf]);

  const findingsBy = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of analysis?.review.findings ?? []) if (f.component && (f.severity === "critical" || f.severity === "high")) m.set(f.component, (m.get(f.component) ?? 0) + 1);
    return m;
  }, [analysis]);

  const live = useMemo(() => {
    const out = new Map<string, { health: Health; utilization: number; rate: number; outRate: number; lag?: number; latency?: number }>();
    if (!arch) return out;
    const idx = sim && playback !== null ? Math.min(playback, sim.series.t.length - 1) : -1;
    for (const c of arch.components) {
      const n = analysis?.peak.byId.get(c.id);
      if (idx >= 0 && sim?.series.nodes[c.id]) {
        const s = sim.series.nodes[c.id];
        out.set(c.id, { health: s.health[idx], utilization: s.utilization[idx], rate: c.type.kind === "source" ? s.outRate[idx] : s.inRate[idx], outRate: s.outRate[idx], lag: s.lag[idx] });
      } else if (n) {
        out.set(c.id, { health: c.type.kind === "pool" ? "idle" : healthOfRho(n.rhoEffective > n.rho ? n.rhoEffective : n.rho, arch.settings.headroom), utilization: n.rho, rate: c.type.kind === "source" ? n.lambdaOut : n.lambdaIn, outRate: n.lambdaOut, latency: c.type.kind === "source" || c.type.kind === "pool" ? undefined : n.latencyP99 });
      }
    }
    return out;
  }, [arch, analysis, sim, playback]);

  const noteNodes = useMemo<NoteNodeT[]>(
    () =>
      Object.entries(spec.notes ?? {}).map(([id, n]) => ({
        id,
        type: "note" as const,
        position: { x: n.x, y: n.y },
        style: { width: n.width ?? 200, height: n.height ?? 120 },
        width: n.width ?? 200,
        height: n.height ?? 120,
        selected: id === selected,
        zIndex: 0,
        data: { text: n.text, color: n.color ?? "yellow" },
      })),
    [spec.notes, selected],
  );

  useEffect(() => {
    if (!arch || empty) {
      // Blank canvas: only notes. While the spec is temporarily invalid, keep the last good components on screen.
      setNodes((prev) => (empty ? noteNodes : [...prev.filter((n) => n.type !== "note"), ...noteNodes]));
      return;
    }
    const layout = spec.layout ?? {};
    const cur = arch.settings.currency;
    const servers = arch.components.filter((c) => c.type.model.host);
    const hosting = analysis?.hosting;
    const idx = sim && playback !== null ? Math.min(playback, sim.series.t.length - 1) : -1;
    // Server frames wrap their residents.
    const nextFrames = new Map<string, Frame>();
    for (const h of servers) {
      const rs = arch.components.filter((c) => c.host === h.id && layout[c.id]);
      if (!rs.length) {
        const p = layout[h.id] ?? { x: 0, y: 0 };
        nextFrames.set(h.id, { x: p.x, y: p.y, w: HOST_EMPTY.w, h: HOST_EMPTY.h });
        continue;
      }
      const xs = rs.map((r) => layout[r.id].x);
      const ys = rs.map((r) => layout[r.id].y);
      const x0 = Math.min(...xs) - HOST_PAD;
      const y0 = Math.min(...ys) - HOST_HEADER - 12;
      const x1 = Math.max(...xs) + NODE_W + HOST_PAD;
      const y1 = Math.max(...ys) + NODE_H + HOST_PAD;
      nextFrames.set(h.id, { x: x0, y: y0, w: Math.max(HOST_EMPTY.w, x1 - x0), h: y1 - y0 });
    }
    frames.current = nextFrames;
    const hostNodes: HostNodeT[] = servers.map((h) => {
      const f = nextFrames.get(h.id)!;
      const r = hosting?.servers.find((s) => s.id === h.id);
      const simCpu = idx >= 0 ? sim?.series.nodes[h.id]?.utilization[idx] : undefined;
      const health: Health = idx >= 0 ? (sim?.series.nodes[h.id]?.health[idx] ?? "idle") : !r ? "idle" : !r.fits || r.cpuFactor < 1 ? "saturated" : r.cpuPeak > r.availableCpu * 0.8 || (r.daysToDiskFull !== undefined && r.daysToDiskFull < 30) ? "warning" : r.residents.length ? "healthy" : "idle";
      return {
        id: h.id,
        type: "host" as const,
        position: { x: f.x, y: f.y },
        selected: h.id === selected,
        zIndex: -1,
        style: { width: f.w, height: f.h },
        data: {
          label: h.label,
          typeRef: h.typeRef,
          plan: r?.planTitle ?? h.type.title,
          monthly: formatMoney((r?.serverMonthly ?? 0) + (r?.overageMonthly ?? 0), cur),
          health,
          cpu: { used: simCpu !== undefined ? simCpu * (r?.availableCpu ?? 1) : (r?.cpuPeak ?? 0), total: r?.availableCpu ?? 1, unit: "vCPU" },
          mem: { used: r?.memReserved ?? 0, total: r?.availableMemGb ?? 1, unit: "GB" },
          disk: { used: r?.diskUsedGb ?? 0, total: r?.diskGb ?? 1, unit: "GB" },
          traffic: r && Number.isFinite(r.trafficTb) ? { used: r.publicOutTbMonth, total: r.trafficTb, unit: "TB/month" } : undefined,
          residents: r?.residents.length ?? 0,
          note: r && !r.fits ? "does not fit" : r?.daysToDiskFull !== undefined && r.daysToDiskFull < 30 ? `disk full in ${Math.round(r.daysToDiskFull)} d` : undefined,
          width: f.w,
          height: f.h,
          dropTarget: dropTarget === h.id,
        },
      };
    });
    const compNodes: ComponentNodeT[] = arch.components
      .filter((c) => !c.type.model.host)
      .map((c) => {
        const m = live.get(c.id);
        const abs = layout[c.id] ?? { x: 0, y: 0 };
        const frame = c.host ? nextFrames.get(c.host) : undefined;
        let extra: string | undefined;
        if (c.type.kind === "pool") {
          const users = arch.components.filter((x) => x.id !== c.id && Object.entries(x.params).some(([k, v]) => k !== "host" && v === c.id)).length;
          const role = str(c.params, "role", "");
          extra = role ? `${role}${c.host ? "" : " · SaaS"}` : `${users} user${users === 1 ? "" : "s"} · ${str(c.params, "size", "") || str(c.params, "pricing", "") || c.type.title}`;
        }
        return {
          id: c.id,
          type: "component" as const,
          position: frame ? { x: abs.x - frame.x, y: abs.y - frame.y } : abs,
          parentId: frame ? c.host : undefined,
          selected: c.id === selected,
          data: {
            label: c.label,
            typeRef: c.typeRef,
            product: c.preset?.title ?? c.type.title,
            family: c.type.family,
            kind: c.type.kind,
            ports: c.type.ports,
            health: m?.health ?? "idle",
            utilization: m?.utilization ?? 0,
            rate: m?.rate ?? 0,
            latency: m?.latency,
            lag: m?.lag,
            extra,
            findings: findingsBy.get(c.id) ?? 0,
            hosted: !!c.host,
            flash: flash?.ids.includes(c.id) ? flash.nonce : undefined,
            replay: idx >= 0,
          },
        };
      });
    setNodes([...hostNodes, ...noteNodes, ...compNodes]);
  }, [arch, analysis, spec.layout, live, selected, findingsBy, sim, playback, dropTarget, noteNodes, empty, flash]);

  const edges = useMemo<Edge[]>(() => {
    if (!arch || empty) return [];
    const out: Edge[] = [];
    for (const f of arch.flows) {
      const from = live.get(f.from);
      const to = live.get(f.to);
      const edgeRate = sim && playback !== null ? (from?.outRate ?? 0) * f.fraction : (analysis?.peak.rates.edges.get(f.id)?.records ?? 0);
      const e: FlowEdgeT = {
        id: f.id,
        source: f.from,
        target: f.to,
        sourceHandle: f.port,
        targetHandle: "in",
        type: "flow",
        zIndex: 1,
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, markerUnits: "userSpaceOnUse", color: edgeColor(f.port, to?.health ?? "healthy") },
        data: { rate: edgeRate, health: to?.health ?? "healthy", port: f.port, label: f.label ?? (f.fraction < 1 ? `${Math.round(f.fraction * 1000) / 10}%` : undefined), animate: true, network: flowNetwork(arch, f) },
      };
      out.push(e);
    }
    for (const c of arch.components) {
      for (const d of c.type.params) {
        if (d.kind !== "ref" || d.key === "host") continue;
        const ref = str(c.params, d.key, "");
        if (ref && arch.byId.has(ref)) out.push({ id: `uses:${ref}->${c.id}:${d.key}`, source: ref, target: c.id, type: "uses", selectable: false, deletable: false, focusable: false });
      }
    }
    return out;
  }, [arch, live, sim, playback, analysis, empty]);

  const absolute = useCallback((n: Node): { x: number; y: number } => {
    const f = n.parentId ? frames.current.get(n.parentId) : undefined;
    return f ? { x: n.position.x + f.x, y: n.position.y + f.y } : n.position;
  }, []);

  /** Server frame under the centre of a dragged component. */
  const serverUnder = useCallback(
    (n: Node): string | undefined => {
      const a = absolute(n);
      const cx = a.x + NODE_W / 2;
      const cy = a.y + NODE_H / 2;
      for (const [id, f] of frames.current) if (cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h) return id;
      return undefined;
    },
    [absolute],
  );

  const onNodesChange = useCallback((changes: NodeChange<AnyNode>[]) => {
    setNodes((ns) => applyNodeChanges(changes, ns));
    for (const ch of changes) if (ch.type === "select" && ch.selected) st.select(ch.id);
  }, [st]);

  const onNodeDrag = useCallback(
    (_: unknown, n: Node) => {
      if (n.type !== "component") return;
      const target = serverUnder(n);
      setDropTarget(target !== useStore.getState().arch?.byId.get(n.id)?.host ? target : undefined);
    },
    [serverUnder],
  );

  const onNodeDragStop = useCallback(
    (_: unknown, n: Node) => {
      setDropTarget(undefined);
      const s = useStore.getState();
      if (n.type === "note") {
        s.setNoteGeometry(n.id, { x: n.position.x, y: n.position.y });
        return;
      }
      const a = s.arch;
      if (!a) return;
      if (n.type === "host") {
        // Moving a server moves its residents.
        const f = frames.current.get(n.id);
        if (!f) return;
        const dx = n.position.x - f.x;
        const dy = n.position.y - f.y;
        const layout = { ...(s.spec.layout ?? {}) };
        layout[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
        for (const c of a.components) if (c.host === n.id && layout[c.id]) layout[c.id] = { x: Math.round(layout[c.id].x + dx), y: Math.round(layout[c.id].y + dy) };
        useStore.setState({ spec: { ...s.spec, layout } });
        return;
      }
      const abs = absolute(n);
      const c = a.byId.get(n.id);
      if (!c) return;
      const target = serverUnder(n);
      st.setPosition(n.id, abs);
      if (target && target !== c.host) {
        if (!profileOf(c.typeRef)) {
          toast.error(`${c.label} is a managed service`, { description: "Only self-hosted products can run on a server. Search the library for a self-hosted alternative." });
          return;
        }
        st.setHost(n.id, target);
        toast.success(`${c.label} now runs on ${a.byId.get(target)?.label}`, { description: "Its compute is now covered by the server; CPU, memory and disk are shared." });
      } else if (!target && c.host) {
        const from = a.byId.get(c.host)?.label;
        st.setHost(n.id, undefined);
        toast(`${c.label} moved off ${from}`, { description: "It is priced as a managed/cloud deployment again." });
      }
    },
    [absolute, serverUnder, st],
  );

  const onConnect = useCallback((c: Connection) => {
    if (c.source && c.target) st.addFlow(c.source, c.sourceHandle ?? "out", c.target);
  }, [st]);

  /** A connection dropped on empty canvas: open the quick-add there and connect whatever gets picked. */
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, cs: FinalConnectionState) => {
      if (cs.isValid || !cs.fromNode || cs.fromHandle?.type !== "source") return;
      const target = (event.target as HTMLElement | null)?.closest(".react-flow__node");
      if (target) return;
      const pt = "changedTouches" in event ? event.changedTouches[0] : event;
      const r = mainRef.current?.getBoundingClientRect();
      if (!r) return;
      st.openQuickAdd({
        screen: { x: pt.clientX - r.left + 8, y: pt.clientY - r.top - 20 },
        flow: rf.screenToFlowPosition({ x: pt.clientX, y: pt.clientY }),
        from: { id: cs.fromNode.id, port: cs.fromHandle.id ?? "out" },
      });
    },
    [rf, st],
  );

  /** Adds a library item at a canvas point, placing it on a server when dropped inside one. */
  const place = useCallback(
    (ref: string, p: { x: number; y: number }, anchor: "center" | "left" = "center") => {
      const pos = anchor === "center" ? { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 } : { x: p.x + 12, y: p.y - NODE_H / 2 };
      const id = st.addComponent(ref, pos);
      const hit = [...frames.current].find(([, f]) => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h)?.[0];
      if (hit && profileOf(ref) && !useStore.getState().arch?.byId.get(id)?.type.model.host) {
        st.setHost(id, hit);
        toast.success(`Placed on ${useStore.getState().arch?.byId.get(hit)?.label ?? hit}`);
      }
      return id;
    },
    [st],
  );

  const pickQuickAdd = useCallback(
    (it: LibraryItem) => {
      const q = useStore.getState().quickAdd;
      if (!q) return;
      st.openQuickAdd(undefined);
      const id = place(it.ref, q.flow, q.from ? "left" : "center");
      if (q.from) st.addFlow(q.from.id, q.from.port, id);
    },
    [place, st],
  );

  const items = useMemo(libraryItems, []);
  const starters = useMemo(() => POPULAR.slice(0, 6).map((r) => items.find((i) => i.ref === r)).filter((x): x is LibraryItem => !!x), [items]);

  return (
    <main
      ref={mainRef}
      data-tour="canvas"
      className="relative col-start-2 row-start-2 min-h-0 min-w-0 overflow-hidden bg-background"
      onPointerMove={(e) => {
        pointer.current = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      }}
      onPointerLeave={() => {
        pointer.current = undefined;
      }}
      onDoubleClick={(e) => {
        const el = e.target as HTMLElement;
        if (!el.classList.contains("react-flow__pane")) return;
        const r = mainRef.current!.getBoundingClientRect();
        st.openQuickAdd({ screen: { x: e.clientX - r.left - 20, y: e.clientY - r.top - 20 }, flow: rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        const type = e.dataTransfer.getData("application/preflight-type");
        if (!type) return;
        e.preventDefault();
        place(type, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
      }}
    >
      <div className="absolute top-3 left-3 z-10 flex items-center gap-0.5 rounded-[8px] border border-border bg-surface p-0.5 shadow-node">
        <Tip content={`${libraryOpen ? "Hide" : "Show"} the library  [`} side="bottom">
          <Button variant="ghost" size="icon-sm" onClick={() => st.setPanels({ library: !libraryOpen })} aria-label={libraryOpen ? "Hide library" : "Show library"}>
            {libraryOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          </Button>
        </Tip>
        <Tip content={`${inspectorOpen ? "Hide" : "Show"} the details panel  ]`} side="bottom">
          <Button variant="ghost" size="icon-sm" onClick={() => st.setPanels({ inspector: !inspectorOpen })} aria-label={inspectorOpen ? "Hide details" : "Show details"}>
            {inspectorOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </Button>
        </Tip>
      </div>
      {!empty && (
        <div className="absolute top-3 right-3 z-10 flex items-center gap-3 rounded-[6px] border border-border bg-surface/92 px-2.5 py-1.5 text-[11px] text-muted shadow-node backdrop-blur">
          {[
            ["Healthy", "var(--ok)"],
            ["Near capacity", "var(--warn)"],
            ["Saturated", "var(--bad)"],
            ["Down", "var(--down)"],
          ].map(([l, c]) => (
            <span key={l} className="flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: c }} />
              {l}
            </span>
          ))}
          <InfoTip term="health" side="bottom" />
        </div>
      )}
      <div className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-[8px] border border-border bg-surface p-1 shadow-pop" data-tour="toolbar">
        <Tip content={<>Search and add a component <Kbd className="ml-1">A</Kbd></>} side="top">
          <Button variant="ghost" size="sm" className="h-8 px-2.5 text-foreground" onClick={openQuickAddAtCenter}>
            <Plus size={15} /> Component
          </Button>
        </Tip>
        <Tip content={<>Sticky note for ideas and questions <Kbd className="ml-1">N</Kbd></>} side="top">
          <Button variant="ghost" size="sm" className="h-8 px-2.5 text-foreground" onClick={() => addNoteAtCenter(false)}>
            <StickyNote size={15} /> Note
          </Button>
        </Tip>
        <span className="mx-1 h-5 w-px bg-border" />
        <Tip content="Tidy up: arrange everything left to right" side="top">
          <Button variant="ghost" size="icon-sm" onClick={() => st.relayout()} aria-label="Tidy up layout" disabled={empty}>
            <LayoutGrid size={15} />
          </Button>
        </Tip>
        <Tip content="Fit everything on screen" side="top">
          <Button variant="ghost" size="icon-sm" onClick={() => rf.fitView({ padding: 0.12, maxZoom: 1, duration: 300 })} aria-label="Fit to screen">
            <Maximize size={15} />
          </Button>
        </Tip>
        <span className="mx-1 h-5 w-px bg-border" />
        <Tip content="Undo (Ctrl+Z)" side="top">
          <Button variant="ghost" size="icon-sm" onClick={() => st.undo()} aria-label="Undo">
            <Undo2 size={15} />
          </Button>
        </Tip>
        <Tip content="Redo (Ctrl+Shift+Z)" side="top">
          <Button variant="ghost" size="icon-sm" onClick={() => st.redo()} aria-label="Redo">
            <Redo2 size={15} />
          </Button>
        </Tip>
      </div>
      {empty && noteCount === 0 && (
        <div className="pointer-events-none absolute inset-0 z-[5] opacity-70 [mask-image:radial-gradient(ellipse_42%_46%_at_50%_50%,transparent_55%,black_100%)]" aria-hidden>
          <Scene make={makeStreamField} fit="fill" className="h-full w-full" label="Event stream" />
        </div>
      )}
      {empty && noteCount === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center p-6">
          <div className="animate-fade-up pointer-events-auto w-[440px] max-w-full rounded-[10px] border border-border bg-surface/95 p-6 shadow-pop backdrop-blur">
            <div className="eyebrow">Blank canvas</div>
            <h2 className="mt-1.5 mb-1.5 text-[18px] font-semibold tracking-tight">Sketch your data platform</h2>
            <p className="m-0 text-[12.5px] leading-relaxed text-muted">
              Start with a source (app events, CDC, devices), then add what ingests, processes and stores it. Connect output ports (right) to input ports (left).
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" onClick={openQuickAddAtCenter}>
                <Plus size={14} /> Add a component
              </Button>
              <Button onClick={() => st.setStartOpen(true)}>
                <FilePlus2 size={14} /> Use a template
              </Button>
              <Button variant="ghost" onClick={() => st.setImportOpen(true)}>
                <Upload size={14} /> Import
              </Button>
            </div>
            <div className="mt-5 eyebrow">Or start with one of these</div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              {starters.map((it, i) => (
                <button
                  key={it.ref}
                  className="flex items-center gap-2 rounded-[6px] border border-border px-2 py-1.5 text-left transition-colors hover:border-border-strong hover:bg-surface-2 focus-ring"
                  onClick={() => {
                    const c = viewCenter();
                    place(it.ref, { x: c.x + (i % 2) * 260 - 130, y: c.y });
                  }}
                >
                  <ProductTile preset={it.preset} type={it.type} size={22} />
                  <span className="grid min-w-0">
                    <span className="truncate text-[12px] font-medium">{it.title}</span>
                    <span className="truncate text-[10.5px] text-subtle">{it.subtitle}</span>
                  </span>
                </button>
              ))}
            </div>
            <p className="mt-4 mb-0 text-[11.5px] text-subtle">
              Tip: double-click anywhere on the canvas to add something there; press <Kbd>N</Kbd> for a sticky note.
            </p>
          </div>
        </div>
      )}
      <QuickAdd onPick={pickQuickAdd} bounds={bounds} />
      <ReplayHud />
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        onNodesDelete={(ns) => ns.forEach((n) => (n.type === "note" ? st.removeNote(n.id) : st.removeComponent(n.id)))}
        onEdgesDelete={(es) => es.forEach((e) => e.type === "flow" && st.removeFlow(e.source, e.target))}
        onPaneClick={() => {
          st.select(undefined);
          if (useStore.getState().quickAdd) st.openQuickAdd(undefined);
        }}
        zoomOnDoubleClick={false}
        onNodeClick={(_, n) => {
          st.select(n.id);
          if (n.type !== "note" && !useStore.getState().inspectorOpen) st.setPanels({ inspector: true });
        }}
        deleteKeyCode={["Delete", "Backspace"]}
        fitView
        fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
        minZoom={0.15}
        proOptions={{ hideAttribution: true }}
        colorMode={theme}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.3} color="var(--grid)" />
        <Controls showInteractive={false} showFitView={false} position="bottom-left" />
        {!empty && (
          <MiniMap
            style={{ width: 168, height: 104 }}
            pannable
            zoomable
            nodeColor={(n) => {
              if (n.type === "host") return "transparent";
              if (n.type === "note") return "var(--note-yellow)";
              const d = n.data as ComponentNodeT["data"];
              return getPreset(d.typeRef)?.color ?? FAMILY_COLORS[d.family] ?? "#64748b";
            }}
            nodeStrokeColor={(n) => (n.type === "host" ? "var(--host-border)" : "transparent")}
            nodeBorderRadius={4}
            maskColor="var(--minimap-mask)"
            position="bottom-right"
          />
        )}
      </ReactFlow>
    </main>
  );
}
