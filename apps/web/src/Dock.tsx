import { useRef, useState } from "react";
import { Activity, Braces, ChevronDown, ChevronUp, Code2, Grid3x3, Scissors, ScanSearch, Server, Shield, Shuffle, Sparkles, TrendingUp, type LucideIcon } from "lucide-react";
import { useStore, type Tab } from "./store";
import { SimulatePanel } from "./panels/SimulatePanel";
import { MonteCarloPanel } from "./panels/MonteCarloPanel";
import { GovernancePanel, OptimizePanel, ReviewPanel, RunwayPanel, YamlPanel } from "./panels/AnalysisPanels";
import { ArchitectPanel, ExportPanel } from "./panels/IOPanels";
import { HostingPanel } from "./panels/HostingPanel";
import { MatrixPanel } from "./panels/MatrixPanel";
import { Button, cn, Empty, InfoTip } from "./components/ui";

interface TabDef {
  id: Tab;
  label: string;
  icon: LucideIcon;
  group: "results" | "tools";
  /** One sentence shown above the panel: what this is and what to do with it. */
  intro: string;
  term?: string;
  /** Works without any component on the canvas. */
  worksEmpty?: boolean;
}

export const TABS: TabDef[] = [
  { id: "matrix", label: "Scenarios", icon: Grid3x3, group: "results", term: "scenario", intro: "Every scenario of this design through the simulator, side by side: SLO outcomes, peak utilization, max lag, dropped records and cost. Click a row to replay it." },
  { id: "simulate", label: "Simulation", icon: Activity, group: "results", term: "simulation", intro: "Tick-by-tick replay of the selected scenario: bursty arrivals, autoscaling delay, backpressure, retries, batch windows and incidents. Click a component to chart it." },
  { id: "montecarlo", label: "Monte Carlo", icon: Shuffle, group: "results", term: "uncertainty", intro: "The scenario repeated with uncertain inputs sampled from their priors: SLO pass probability, P10–P90 cost and P(data loss)." },
  { id: "review", label: "Review", icon: ScanSearch, group: "results", term: "score", intro: "Design-review findings by severity, each with evidence and a recommendation. Many apply as one-click patches." },
  { id: "hosting", label: "Servers", icon: Server, group: "results", term: "server", intro: "Self-hosted placement: CPU, memory, disk and egress fit per server at peak, contention, backups (RPO/RTO) and full TCO." },
  { id: "runway", label: "Runway", icon: TrendingUp, group: "results", term: "runway", intro: "Traffic compounded month by month: when each component saturates and what the design will cost by then." },
  { id: "governance", label: "Privacy", icon: Shield, group: "results", term: "classification", intro: "PII lineage, residency crossings and GDPR artefacts (Article 30 register, data-subject request plan)." },
  { id: "optimize", label: "Optimize", icon: Scissors, group: "tools", intro: "Searches tunable parameters for the cheapest configuration that keeps utilization under the headroom target and every SLO passing, then verifies it with Monte Carlo." },
  { id: "architect", label: "AI architect", icon: Sparkles, group: "tools", worksEmpty: true, intro: "Describe the requirements; Claude drafts candidate architectures and verifies every claim with this simulator." },
  { id: "export", label: "Export", icon: Code2, group: "tools", intro: "Terraform, Docker Compose, Kafka topic configs, Kubernetes, dbt/Airflow/Dagster scaffolding, alert rules, runbooks and an ADR, sized from the analysis." },
  { id: "yaml", label: "YAML", icon: Braces, group: "tools", worksEmpty: true, intro: "The design as code. Edit it here or keep it in git; the canvas updates on every valid change." },
];

function loadHeight(): number {
  try {
    const v = Number(localStorage.getItem("preflight-dock-height"));
    return Number.isFinite(v) && v >= 180 ? Math.min(v, 720) : 300;
  } catch {
    return 300;
  }
}

export function Dock() {
  const tab = useStore((s) => s.tab);
  const open = useStore((s) => s.dockOpen);
  const hasDesign = useStore((s) => Object.keys(s.spec.components).length > 0);
  const findings = useStore((s) => s.analysis?.review.findings.filter((f) => f.severity === "critical" || f.severity === "high").length ?? 0);
  const servers = useStore((s) => s.analysis?.hosting.servers.length ?? 0);
  const hasSim = useStore((s) => !!s.sim);
  const [height, setHeight] = useState(loadHeight);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const st = useStore.getState();
  const def = TABS.find((t) => t.id === tab) ?? TABS[0];

  const tabButton = (t: TabDef) => {
    const active = t.id === tab && open;
    return (
      <button
        key={t.id}
        className={cn(
          "relative flex h-10 items-center gap-1.5 px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors focus-ring",
          active ? "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:bg-accent" : "text-muted hover:text-foreground",
        )}
        onClick={() => (active ? st.setDockOpen(false) : st.setTab(t.id))}
      >
        <t.icon size={14} className={active ? "text-accent" : undefined} />
        {t.label}
        {t.id === "review" && findings > 0 && <span className="rounded-[4px] bg-bad px-1.5 font-mono text-[10px] leading-4 font-semibold text-white">{findings}</span>}
        {t.id === "hosting" && servers > 0 && <span className="rounded-[4px] bg-surface-3 px-1.5 font-mono text-[10px] leading-4 font-semibold text-muted">{servers}</span>}
        {t.id === "simulate" && hasSim && !active && <span className="size-1.5 rounded-full bg-accent" title="New results" />}
      </button>
    );
  };

  return (
    <section className="relative col-span-3 row-start-3 flex min-h-0 flex-col border-t border-border bg-surface" style={{ height: open ? (tab === "matrix" ? Math.max(height, 420) : height) : 40 }}>
      {open && (
        <div
          className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
          title="Drag to resize"
          onPointerDown={(e) => {
            drag.current = { y: e.clientY, h: height };
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            setHeight(Math.max(180, Math.min(window.innerHeight - 220, drag.current.h + drag.current.y - e.clientY)));
          }}
          onPointerUp={() => {
            drag.current = null;
            try {
              localStorage.setItem("preflight-dock-height", String(height));
            } catch {
              /* ignore */
            }
          }}
        />
      )}
      <nav className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2" data-tour="dock">
        <span className="eyebrow px-2 !text-[9.5px]">Results</span>
        {TABS.filter((t) => t.group === "results").map(tabButton)}
        <span className="mx-2 h-4 w-px bg-border" />
        <span className="eyebrow px-2 !text-[9.5px]">Tools</span>
        {TABS.filter((t) => t.group === "tools").map(tabButton)}
        <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={() => st.setDockOpen(!open)} aria-label={open ? "Collapse panel" : "Expand panel"}>
          {open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </Button>
      </nav>
      {open && (
        <div className="min-h-0 flex-1 overflow-auto bg-background/50 px-4 pt-3 pb-4">
          <p className="mt-0 mb-3 flex max-w-4xl items-center gap-1.5 text-[12px] leading-snug text-muted">
            <span className="font-semibold text-foreground">{def.label}.</span> {def.intro}
            {def.term && <InfoTip term={def.term} />}
          </p>
          {!hasDesign && !def.worksEmpty ? (
            <Empty>
              <span className="font-medium text-foreground">Nothing to show yet</span>
              <span>Add components to the canvas (drag from the library, or double-click the canvas) and results appear here.</span>
            </Empty>
          ) : (
            <>
              {tab === "matrix" && <MatrixPanel />}
              {tab === "simulate" && <SimulatePanel />}
              {tab === "montecarlo" && <MonteCarloPanel />}
              {tab === "review" && <ReviewPanel />}
              {tab === "hosting" && <HostingPanel />}
              {tab === "optimize" && <OptimizePanel />}
              {tab === "runway" && <RunwayPanel />}
              {tab === "governance" && <GovernancePanel />}
              {tab === "architect" && <ArchitectPanel />}
              {tab === "export" && <ExportPanel />}
              {tab === "yaml" && <YamlPanel />}
            </>
          )}
        </div>
      )}
    </section>
  );
}
