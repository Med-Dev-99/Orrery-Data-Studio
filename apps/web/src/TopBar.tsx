import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Check, ChevronDown, CloudOff, Copy, Download, FilePlus2, FolderOpen, Gauge, Home, Keyboard, Link2, Moon, Pencil, Play, Route, Sun, Trash2, Upload, Command as CommandIcon, CircleHelp, Shuffle } from "lucide-react";
import { toast } from "sonner";
import { effectiveTraffic, formatMoney, formatPct, stringifyArchitecture, trafficMultiplier, type ResolvedArchitecture } from "@preflight/core";
import { shareUrl, useStore } from "./store";
import { listDesigns, setFlag, timeAgo } from "./designs";
import { humanize } from "./glossary";
import { toggleTheme, useTheme } from "./theme";
import { Link } from "./router";
import { download } from "./ui";
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, InfoTip, Kbd, Tip } from "./components/ui";
import { Logo } from "./components/Logo";

function Readout({ label, value, tone, term, detail, muted }: { label: string; value: string; tone?: "ok" | "warn" | "bad"; term: string; detail?: string; muted?: boolean }) {
  // Flash briefly when the value changes, so the effect of an edit is visible.
  const prev = useRef(value);
  const [flash, setFlash] = useState(0);
  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    setFlash((f) => f + 1);
  }, [value]);
  return (
    <div className="flex flex-col leading-tight">
      <span className="flex items-center gap-1 text-[10.5px] whitespace-nowrap text-muted">
        {label}
        <InfoTip term={term} />
      </span>
      <Tip content={detail}>
        <span key={flash} className={cn("-mx-1 rounded-[4px] px-1 font-mono text-[14px] font-medium tabular", flash > 0 && "motion-safe:animate-[readout-flash_1s_ease-out]", muted && "text-subtle", tone === "ok" && "text-ok", tone === "warn" && "text-warn", tone === "bad" && "text-bad")}>{value}</span>
      </Tip>
    </div>
  );
}

function DesignMenu() {
  const spec = useStore((s) => s.spec);
  const designId = useStore((s) => s.designId);
  const saveFailed = useStore((s) => s.saveFailed);
  const [renaming, setRenaming] = useState(false);
  const st = useStore.getState();
  const recent = listDesigns().filter((d) => d.id !== designId).slice(0, 5);
  if (renaming) {
    return (
      <input
        autoFocus
        defaultValue={spec.name}
        className="h-8 w-64 rounded-[6px] border border-ring bg-input px-2 text-[13px] font-medium outline-none"
        onBlur={(e) => {
          st.renameDesign(e.target.value);
          setRenaming(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setRenaming(false);
        }}
        aria-label="Design name"
      />
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="max-w-56 gap-1.5 px-2 text-[13px] font-semibold text-foreground 2xl:max-w-72" data-tour="design-menu">
            <span className="truncate">{spec.name}</span>
            <ChevronDown size={14} className="text-subtle" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-72">
          <DropdownMenuItem onSelect={() => st.setStartOpen(true)}>
            <FilePlus2 size={14} className="text-subtle" /> New design…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setTimeout(() => setRenaming(true), 0)}>
            <Pencil size={14} className="text-subtle" /> Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => { st.duplicateDesign(); toast.success("Duplicated", { description: "You are now editing the copy." }); }}>
            <Copy size={14} className="text-subtle" /> Duplicate
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => st.setImportOpen(true)}>
            <Upload size={14} className="text-subtle" /> Import from a file…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => download(`${spec.name.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase() || "design"}.yaml`, stringifyArchitecture(spec), "text/yaml")}>
            <Download size={14} className="text-subtle" /> Download as YAML
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              void navigator.clipboard?.writeText(shareUrl(spec));
              toast.success("Link copied", { description: "Anyone with the link opens a copy of this design. Nothing is uploaded: the design is inside the link." });
            }}
          >
            <Link2 size={14} className="text-subtle" /> Copy share link
          </DropdownMenuItem>
          {recent.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Recent designs</DropdownMenuLabel>
              {recent.map((d) => (
                <DropdownMenuItem key={d.id} onSelect={() => st.openDesign(d.id)}>
                  <FolderOpen size={14} className="shrink-0 text-subtle" />
                  <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  <span className="shrink-0 text-[11px] text-subtle">{timeAgo(d.updatedAt)}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={() => st.setStartOpen(true)}>
                <span className="pl-[22px] text-muted">All designs…</span>
              </DropdownMenuItem>
            </>
          )}
          {designId && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-bad"
                onSelect={() => {
                  if (confirm(`Delete “${spec.name}” from this browser? This cannot be undone.`)) {
                    st.deleteDesign(designId);
                    toast(`Deleted ${spec.name}`);
                  }
                }}
              >
                <Trash2 size={14} /> Delete design
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {(designId || saveFailed) && (
        <Tip content={saveFailed ? "Not saved: this browser's storage is full or blocked. Download the YAML to keep your work." : "Saved automatically in this browser"}>
          <span className={cn("flex items-center gap-1 text-[11px] whitespace-nowrap", saveFailed ? "text-bad" : "text-subtle")}>
            {saveFailed ? <CloudOff size={13} /> : <Check size={13} />}
            <span className="hidden 2xl:inline">{saveFailed ? "Not saved" : "Saved"}</span>
          </span>
        </Tip>
      )}
    </div>
  );
}

/** Traffic shape of a scenario over one day (first source), with incident markers. Shared scale across scenarios. */
function useSparks(arch: ResolvedArchitecture | undefined) {
  return useMemo(() => {
    const src = arch?.components.find((c) => c.type.kind === "source");
    if (!arch || !src) return undefined;
    const curves = new Map<string, { vals: number[]; incidents: number[] }>();
    for (const sc of arch.scenarios.values()) {
      const tr = effectiveTraffic(src, sc);
      curves.set(sc.name, { vals: Array.from({ length: 49 }, (_, i) => trafficMultiplier(tr, i * 1800, 86400)), incidents: sc.incidents.map((x) => (x.at % 86400) / 86400) });
    }
    const max = Math.max(0.001, ...[...curves.values()].flatMap((c) => c.vals));
    return { curves, max };
  }, [arch]);
}

function Spark({ vals, incidents, max }: { vals: number[]; incidents: number[]; max: number }) {
  const d = vals.map((v, i) => `${i ? "L" : "M"}${((i / (vals.length - 1)) * 88).toFixed(1)},${(21 - (v / max) * 18).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 88 22" className="h-[22px] w-[88px] shrink-0" aria-hidden>
      <path d={`${d} L88,21 L0,21 Z`} fill="color-mix(in srgb, var(--accent) 14%, transparent)" />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.2" />
      {incidents.map((x, k) => (
        <rect key={k} x={x * 88 - 1} y="0" width="2" height="22" fill="var(--bad)" opacity="0.8" />
      ))}
    </svg>
  );
}

function ScenarioPicker() {
  const arch = useStore((s) => s.arch);
  const scenario = useStore((s) => s.scenario);
  const st = useStore.getState();
  const scenarios = arch ? [...arch.scenarios.values()].filter((s) => s.name !== "growth") : [];
  const current = scenarios.find((s) => s.name === scenario);
  const sparks = useSparks(arch);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={!arch}>
        <button className="flex h-8 w-44 items-center gap-2 2xl:w-52 rounded-[6px] border border-border-strong/80 bg-surface px-2.5 text-left transition-colors hover:bg-surface-2 focus-ring disabled:opacity-50" data-tour="scenario" aria-label="Traffic scenario">
          <Route size={14} className="shrink-0 text-subtle" />
          <span className="grid min-w-0 flex-1 leading-none">
            <span className="text-[9.5px] text-subtle">Scenario</span>
            <span className="truncate text-[12.5px] font-medium">{humanize(current?.name ?? "baseline")}</span>
          </span>
          <ChevronDown size={14} className="shrink-0 text-subtle" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-[400px]">
        <DropdownMenuLabel>Scenario · source traffic over 24 h, incidents in red</DropdownMenuLabel>
        {scenarios.map((s) => (
          <DropdownMenuItem key={s.name} selected={s.name === scenario} onSelect={() => st.setScenario(s.name)}>
            {sparks?.curves.get(s.name) && <Spark {...sparks.curves.get(s.name)!} max={sparks.max} />}
            <span className="grid min-w-0">
              <span className="font-medium">{humanize(s.name)}</span>
              <span className="text-[11px] leading-snug whitespace-normal text-muted">{s.description ?? ""}</span>
            </span>
          </DropdownMenuItem>
        ))}
        {scenarios.length <= 1 && <div className="px-2 pt-1 pb-2 text-[11px] leading-snug text-subtle">Add spikes and incidents in the YAML tab under <code>scenarios:</code>, or open a template to see examples.</div>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HelpMenu() {
  const st = useStore.getState();
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  return (
    <DropdownMenu>
      <Tip content="Help">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Help" data-tour="help">
            <CircleHelp size={16} />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem
          onSelect={() => {
            setFlag("tour-done", false);
            st.setTourStep(0);
          }}
        >
          <Gauge size={14} className="text-subtle" /> Take the guided tour
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => st.setGlossaryOpen(true)}>
          <BookOpen size={14} className="text-subtle" /> Glossary
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => st.setShortcutsOpen(true)}>
          <Keyboard size={14} className="text-subtle" /> Keyboard shortcuts
          <Kbd className="ml-auto">?</Kbd>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => st.setPaletteOpen(true)}>
          <CommandIcon size={14} className="text-subtle" /> Search everything
          <span className="ml-auto flex gap-0.5">
            <Kbd>{mac ? "⌘" : "Ctrl"}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => (window.location.href = "/")}>
          <Home size={14} className="text-subtle" /> Preflight home page
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TopBar() {
  const arch = useStore((s) => s.arch);
  const analysis = useStore((s) => s.analysis);
  const simRunning = useStore((s) => s.simRunning);
  const mcRunning = useStore((s) => s.mcRunning);
  const mcProgress = useStore((s) => s.mcProgress);
  const mc = useStore((s) => s.mc);
  const sim = useStore((s) => s.sim);
  const theme = useTheme();
  const st = useStore.getState();
  const cur = arch?.settings.currency ?? "USD";
  const has = !!arch && !!analysis;
  const slos = mc ? mc.slos.map((s) => s.passRate >= 0.95) : sim ? sim.slos.map((s) => s.pass) : analysis ? analysis.peak.slos.map((s) => s.pass) : [];
  const passed = slos.filter(Boolean).length;
  const maxRho = analysis?.peak.maxRho ?? 0;
  const score = analysis?.review.score;
  const cost = mc ? mc.monthlyCost.p50 : sim ? sim.monthlyCost : (analysis?.avg.monthlyCost ?? 0);
  const servers = analysis?.hosting.servers.length ?? 0;
  const bottleneck = analysis?.peak.bottleneck ? arch?.byId.get(analysis.peak.bottleneck.id)?.label : undefined;
  const source = mc ? "Median of the Monte Carlo runs." : sim ? "From the last simulation." : "Analytic estimate at average load. Run a simulation for the tick-by-tick result.";
  return (
    <header className="col-span-3 row-start-1 flex h-[52px] items-center gap-3 border-b border-border bg-surface px-3">
      <Link href="/" className="flex shrink-0 items-center gap-2 rounded-[6px] pr-1 focus-ring" aria-label="Preflight home">
        <Logo size={22} />
        <span className="hidden text-[13.5px] font-semibold tracking-tight lg:inline">Preflight</span>
      </Link>
      <span className="h-5 w-px bg-border" />
      <DesignMenu />
      <div className="ml-auto flex items-center gap-2" data-tour="run">
        <ScenarioPicker />
        <Tip content={has ? "Simulate the scenario tick by tick, then replay it on the canvas (Ctrl+Enter)" : "Add a component first"}>
          <span>
            <Button variant="accent" disabled={!has || simRunning} onClick={() => st.runSimulation()} className="h-8 px-3.5">
              {simRunning ? <span className="spinner" /> : <Play size={13} fill="currentColor" />} Run simulation
            </Button>
          </span>
        </Tip>
        <Tip content={has ? "Monte Carlo: 30 runs with uncertain inputs sampled, for SLO pass probabilities and cost ranges" : "Add a component first"}>
          <span>
            <Button disabled={!has || mcRunning} onClick={() => st.runMonteCarlo(30).then(() => st.setTab("montecarlo"))} className="h-8">
              {mcRunning ? (
                <>
                  <span className="spinner" /> {mcProgress ? `${mcProgress[0]}/${mcProgress[1]}` : ""}
                </>
              ) : (
                <>
                  <Shuffle size={14} /> Monte Carlo
                </>
              )}
            </Button>
          </span>
        </Tip>
      </div>
      <span className="h-6 w-px bg-border" />
      <div className="flex items-center gap-3.5 pl-1" data-tour="readouts">
        <Readout label="Cost / month" term="cost" value={has ? formatMoney(cost, cur) : "—"} muted={!has} detail={has ? `${source}${analysis && analysis.hosting.totals.labourRate > 0 ? `\nIncludes ${formatMoney(analysis.hosting.totals.labourMonthly, cur)} of ops labour.` : ""}` : undefined} />
        {servers > 0 && <Readout label="Servers" term="server" value={`${servers}`} tone={analysis!.hosting.servers.every((s) => s.fits) ? undefined : "bad"} detail={`${formatMoney(analysis!.hosting.totals.serversMonthly, cur)}/month on servers`} />}
        <Readout label="Peak util." term="load" value={has ? formatPct(maxRho) : "—"} muted={!has} tone={!has ? undefined : maxRho >= 1 ? "bad" : maxRho >= (arch?.settings.headroom ?? 0.8) ? "warn" : "ok"} detail={bottleneck ? `Bottleneck: ${bottleneck} (analytic, at peak).` : undefined} />
        <Readout label="SLOs met" term="goals" value={has ? (slos.length ? `${passed}/${slos.length}` : "none") : "—"} muted={!has || slos.length === 0} tone={!has || slos.length === 0 ? undefined : passed === slos.length ? "ok" : "bad"} detail={mc ? "SLOs that pass in at least 95% of the Monte Carlo runs." : sim ? "SLOs in the last simulation." : has ? "Analytic estimate at peak." : undefined} />
        <Readout label="Review" term="score" value={score === undefined ? "—" : `${score}`} muted={score === undefined} tone={score === undefined ? undefined : score >= 80 ? "ok" : score >= 50 ? "warn" : "bad"} detail={score === undefined ? undefined : "Review score out of 100. Open the Review tab for findings."} />
      </div>
      <span className="h-6 w-px bg-border" />
      <div className="flex items-center gap-0.5">
        <HelpMenu />
        <Tip content={theme === "dark" ? "Light theme" : "Dark theme"}>
          <Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={toggleTheme}>
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </Button>
        </Tip>
      </div>
    </header>
  );
}
