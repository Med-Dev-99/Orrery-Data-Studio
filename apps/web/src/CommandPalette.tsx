import { useMemo, useState } from "react";
import { Command } from "cmdk";
import { Activity, BookOpen, Braces, Code2, Grid3x3, FilePlus2, FolderOpen, Gauge, LayoutGrid, Moon, PencilRuler, ScanSearch, Scissors, Search, Server, Shuffle, StickyNote, Sun, Upload, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { useReactFlow } from "@xyflow/react";
import { EXAMPLES, exampleSpec, useStore } from "./store";
import { listDesigns, setFlag, timeAgo } from "./designs";
import { toggleTheme, useTheme } from "./theme";
import { libraryItems } from "./Palette";
import { ProductTile } from "./icons";
import { Dialog, Kbd } from "./components/ui";

const itemClass = "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[12.5px] text-foreground select-none";

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const arch = useStore((s) => s.arch);
  const theme = useTheme();
  const designId = useStore((s) => s.designId);
  const analysis = useStore((s) => s.analysis);
  const [q, setQ] = useState("");
  const st = useStore.getState();
  const rf = useReactFlow();
  const items = useMemo(libraryItems, []);
  const close = () => {
    st.setPaletteOpen(false);
    setQ("");
  };
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const servers = arch?.components.filter((c) => c.type.model.host) ?? [];
  const fixable = analysis?.review.findings.filter((f) => f.fix) ?? [];
  const designs = open ? listDesigns().filter((d) => d.id !== designId) : [];
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? st.setPaletteOpen(true) : close())} title="Command palette">
      <Command loop className="flex max-h-[60vh] flex-col" filter={(value, search, keywords) => {
        const hay = `${value} ${(keywords ?? []).join(" ")}`.toLowerCase();
        return search.toLowerCase().split(/\s+/).every((w) => hay.includes(w)) ? 1 : 0;
      }}>
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search size={15} className="text-subtle" />
          <Command.Input value={q} onValueChange={setQ} autoFocus placeholder="Add a component, open a design, run a command…" className="h-11 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-subtle" />
          <Kbd>Esc</Kbd>
        </div>
        <Command.List className="min-h-0 overflow-y-auto p-1.5">
          <Command.Empty className="px-3 py-6 text-center text-[12.5px] text-muted">Nothing matches “{q}”.</Command.Empty>
          <Command.Group heading="Design">
            <Command.Item className={itemClass} onSelect={run(() => st.newDesign())} keywords={["new", "blank", "empty", "whiteboard", "canvas"]}>
              <PencilRuler size={15} className="text-subtle" /> New blank canvas
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => st.setStartOpen(true))} keywords={["new", "template", "start", "home"]}>
              <FilePlus2 size={15} className="text-subtle" /> New from a template…
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => st.setImportOpen(true))} keywords={["dbt", "terraform", "openlineage", "yaml", "file"]}>
              <Upload size={15} className="text-subtle" /> Import from a file…
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => window.dispatchEvent(new Event("preflight:add-note")))} keywords={["sticky", "comment", "annotation"]}>
              <StickyNote size={15} className="text-subtle" /> Add a sticky note
            </Command.Item>
          </Command.Group>
          <Command.Group heading="Run and check">
            <Command.Item className={itemClass} onSelect={run(() => void st.runSimulation())} keywords={["run", "play", "simulate"]} disabled={!arch}>
              <Activity size={15} className="text-subtle" /> Run simulation
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => void st.runMonteCarlo(30).then(() => st.setTab("montecarlo")))} keywords={["uncertainty", "probability", "monte carlo"]} disabled={!arch}>
              <Shuffle size={15} className="text-subtle" /> Run Monte Carlo (30 runs)
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => void st.runMatrix())} keywords={["matrix", "all scenarios", "compare", "board"]} disabled={!arch}>
              <Grid3x3 size={15} className="text-subtle" /> Run all scenarios (matrix)
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => st.setTab("review"))} keywords={["findings", "audit", "score"]}>
              <ScanSearch size={15} className="text-subtle" /> Open the design review
            </Command.Item>
            {fixable.length > 0 && (
              <Command.Item
                className={itemClass}
                onSelect={run(() => {
                  st.applyPatches(fixable.flatMap((f) => f.fix!.patches));
                  toast.success(`Applied ${fixable.length} fixes`);
                })}
                keywords={["fix", "auto"]}
              >
                <Wand2 size={15} className="text-subtle" /> Apply all {fixable.length} review fixes
              </Command.Item>
            )}
            <Command.Item className={itemClass} onSelect={run(() => st.setTab("hosting"))} keywords={["vps", "servers", "self-host", "tco"]}>
              <Server size={15} className="text-subtle" /> Open the servers report
            </Command.Item>
            <Command.Item
              className={itemClass}
              onSelect={run(() => {
                useStore.setState({ exportTargets: ["selfhost"] });
                st.setTab("export");
              })}
              keywords={["docker", "compose", "ansible", "terraform", "generate", "bundle"]}
            >
              <Code2 size={15} className="text-subtle" /> Export the self-host bundle (Docker Compose, backups…)
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => st.setTab("optimize"))} keywords={["cheapest", "tune", "optimize"]}>
              <Scissors size={15} className="text-subtle" /> Optimize cost (cheapest configuration meeting every SLO)
            </Command.Item>
            <Command.Item
              className={itemClass}
              onSelect={run(() => {
                st.relayout();
                setTimeout(() => void rf.fitView({ padding: 0.06, duration: 250 }), 80);
              })}
              keywords={["arrange", "layout"]}
            >
              <LayoutGrid size={15} className="text-subtle" /> Tidy up the layout
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => st.setTab("yaml"))} keywords={["spec", "code"]}>
              <Braces size={15} className="text-subtle" /> Edit YAML
            </Command.Item>
          </Command.Group>
          <Command.Group heading="Help">
            <Command.Item className={itemClass} onSelect={run(() => { setFlag("tour-done", false); st.setTourStep(0); })} keywords={["tour", "onboarding", "guide", "help"]}>
              <Gauge size={15} className="text-subtle" /> Take the guided tour
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(() => st.setGlossaryOpen(true))} keywords={["glossary", "terms", "help", "slo", "p99", "lag"]}>
              <BookOpen size={15} className="text-subtle" /> Glossary
            </Command.Item>
            <Command.Item className={itemClass} onSelect={run(toggleTheme)} keywords={["dark", "light", "theme"]}>
              {theme === "dark" ? <Sun size={15} className="text-subtle" /> : <Moon size={15} className="text-subtle" />} Switch to {theme === "dark" ? "light" : "dark"} theme
            </Command.Item>
          </Command.Group>
          {designs.length > 0 && (
            <Command.Group heading="Your designs">
              {designs.slice(0, 8).map((d) => (
                <Command.Item key={d.id} value={`design ${d.name} ${d.id}`} className={itemClass} onSelect={run(() => st.openDesign(d.id))}>
                  <FolderOpen size={15} className="text-subtle" />
                  <span className="flex-1 truncate">{d.name}</span>
                  <span className="text-[11px] text-subtle">{timeAgo(d.updatedAt)}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {arch && arch.components.length > 0 && (
            <Command.Group heading="Go to component">
              {arch.components.map((c) => (
                <Command.Item
                  key={c.id}
                  value={`goto ${c.label} ${c.id}`}
                  className={itemClass}
                  onSelect={run(() => {
                    st.select(c.id);
                    void rf.fitView({ nodes: [{ id: c.id }], padding: 0.8, maxZoom: 1.2, duration: 300 });
                  })}
                >
                  <ProductTile preset={c.preset} type={c.type} size={20} />
                  <span className="flex-1 truncate">{c.label}</span>
                  <span className="truncate text-[11px] text-subtle">{c.preset?.title ?? c.type.title}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          <Command.Group heading="New from a template">
            {EXAMPLES.map((e) => (
              <Command.Item
                key={e.id}
                value={`example ${e.title}`}
                keywords={[e.description]}
                className={itemClass}
                onSelect={run(() => {
                  st.newDesign({ spec: exampleSpec(e.id) });
                  toast(`Opened ${e.title}`, { description: "This is your own copy." });
                })}
              >
                <FilePlus2 size={15} className="text-subtle" />
                <span>{e.title}</span>
                <span className="truncate text-[11px] text-subtle">{e.description}</span>
              </Command.Item>
            ))}
          </Command.Group>
          {q.trim().length > 0 && (
            <Command.Group heading="Add component">
              {items.slice(0, 600).map((it) => (
                <Command.Item
                  key={it.ref}
                  value={`add ${it.title} ${it.ref}`}
                  keywords={[it.haystack]}
                  className={itemClass}
                  onSelect={run(() => {
                    const id = st.addComponent(it.ref);
                    const sel = useStore.getState().selected;
                    const target = sel && sel !== id ? useStore.getState().arch?.byId.get(sel) : undefined;
                    if (target?.type.model.host && it.selfHostable && !it.type.model.host) {
                      st.setHost(id, target.id);
                      toast.success(`Added ${it.title} on ${target.label}`);
                    } else toast.success(`Added ${it.title}`);
                  })}
                >
                  <ProductTile preset={it.preset} type={it.type} size={20} />
                  <span className="flex-1 truncate">{it.title}</span>
                  <span className="truncate text-[11px] text-subtle">{it.subtitle}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {servers.length > 0 && q.trim().length === 0 && (
            <div className="px-2 pt-2 pb-1 text-[11px] text-subtle">Tip: select a server first, then add a self-hosted product to place it there.</div>
          )}
        </Command.List>
      </Command>
    </Dialog>
  );
}
