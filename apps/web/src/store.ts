import { create } from "zustand";
import {
  analyze,
  analyzeHosting,
  applyPatches,
  cloneSpec,
  getComponentType,
  getPreset,
  parseArchitectureYaml,
  resolveArchitecture,
  review,
  stringifyArchitecture,
  type AnalyticResult,
  type ArchitectureSpec,
  type HostingReport,
  type Issue,
  type MonteCarloResult,
  type NoteSpec,
  type OptimizeResult,
  type RawParamValue,
  type ResolvedArchitecture,
  type ReviewResult,
  type SimResult,
  type SpecPatch,
} from "@preflight/core";
import { autoLayout } from "./layout";
import { runInWorker } from "./workerClient";
import { EXAMPLES, getExample } from "./examples";
import { getCurrentId, getDesign, listDesigns, newDesignId, putDesign, removeDesign, setCurrentId } from "./designs";

export type Tab = "matrix" | "simulate" | "montecarlo" | "review" | "hosting" | "optimize" | "runway" | "governance" | "yaml" | "export" | "architect";

interface Analysis {
  peak: AnalyticResult;
  avg: AnalyticResult;
  review: ReviewResult;
  hosting: HostingReport;
}

/** Where the quick-add search opens: at the pointer, optionally continuing a connection dragged into empty space. */
export interface QuickAdd {
  screen: { x: number; y: number };
  flow: { x: number; y: number };
  from?: { id: string; port: string };
}

export const BLANK_NAME = "Untitled design";

export type MatrixStatus = "PASS" | "SLO MISS" | "DATA LOSS";

/** One scenario of the current design, simulated. */
export interface MatrixRow {
  scenario: string;
  description?: string;
  sim: SimResult;
  passed: number;
  total: number;
  peakUtil: number;
  worstLag: number;
  worstLagAt?: string;
  lost: number;
  cost: number;
  status: MatrixStatus;
}

export function matrixRow(scenario: string, description: string | undefined, sim: SimResult): MatrixRow {
  const nodes = sim.nodes.filter((n) => n.kind !== "source");
  const worst = nodes.reduce<(typeof nodes)[number] | undefined>((a, b) => (!a || b.maxLagSeconds > a.maxLagSeconds ? b : a), undefined);
  const passed = sim.slos.filter((x) => x.pass).length;
  return {
    scenario,
    description,
    sim,
    passed,
    total: sim.slos.length,
    peakUtil: Math.max(0, ...nodes.map((n) => n.peakOfferedLoad)),
    worstLag: worst?.maxLagSeconds ?? 0,
    worstLagAt: worst && worst.maxLagSeconds > 0 ? worst.label : undefined,
    lost: sim.lost.total,
    cost: sim.monthlyCost,
    status: passed === sim.slos.length ? "PASS" : sim.lost.total > 0 ? "DATA LOSS" : "SLO MISS",
  };
}

/** Replay speeds, in samples per second. */
export const PLAY_SPEEDS = [10, 40, 160] as const;

interface State {
  spec: ArchitectureSpec;
  yamlText: string;
  yamlIssues: Issue[];
  arch?: ResolvedArchitecture;
  issues: Issue[];
  analysis?: Analysis;
  scenario: string;
  selected?: string;
  tab: Tab;
  dockOpen: boolean;
  /** Incremented when the canvas should fit the whole design into view (new design loaded, re-layout). */
  fitNonce: number;
  paletteOpen: boolean;
  /** Generator targets preselected when the Export tab opens. */
  exportTargets?: string[];
  sim?: SimResult;
  simRunning: boolean;
  mc?: MonteCarloResult;
  mcRunning: boolean;
  mcProgress?: [number, number];
  opt?: OptimizeResult;
  optRunning: boolean;
  error?: string;
  playback: number | null;
  playing: boolean;
  history: ArchitectureSpec[];
  future: ArchitectureSpec[];
  // design library + chrome
  booted: boolean;
  designId?: string;
  designCreatedAt?: number;
  saveFailed: boolean;
  startOpen: boolean;
  importOpen: boolean;
  glossaryOpen: boolean;
  shortcutsOpen: boolean;
  /** Onboarding tour step, null when closed. */
  tourStep: number | null;
  libraryOpen: boolean;
  inspectorOpen: boolean;
  quickAdd?: QuickAdd;
  /** Every scenario of the current design, simulated (cleared when the design changes). */
  matrix?: { rows: MatrixRow[]; running: boolean; progress: [number, number] };
  /** Samples per second while replaying. */
  playSpeed: number;
  /** Components touched by the last applied fix, to flash on the canvas. */
  flash?: { ids: string[]; nonce: number };
  // actions
  boot(): void;
  newDesign(opts?: { spec?: ArchitectureSpec; name?: string }): void;
  openDesign(id: string): void;
  renameDesign(name: string): void;
  duplicateDesign(): void;
  deleteDesign(id: string): void;
  loadSpec(spec: ArchitectureSpec, opts?: { relayout?: boolean; keepHistory?: boolean }): void;
  setYamlText(text: string): void;
  commit(mutator: (s: ArchitectureSpec) => ArchitectureSpec): void;
  setParam(id: string, key: string, value: RawParamValue | undefined): void;
  setComponentField(id: string, field: "label" | "region" | "az" | "host", value: string | undefined): void;
  /** Places a component on a server (or takes it off with undefined). */
  setHost(id: string, host: string | undefined): void;
  setPaletteOpen(open: boolean): void;
  setData(id: string, data: ArchitectureSpec["components"][string]["data"]): void;
  addComponent(type: string, pos?: { x: number; y: number }): string;
  removeComponent(id: string): void;
  renameComponent(id: string, next: string): void;
  addFlow(from: string, port: string, to: string): void;
  removeFlow(from: string, to: string): void;
  setPosition(id: string, pos: { x: number; y: number }): void;
  addNote(pos: { x: number; y: number }, text?: string): string;
  updateNote(id: string, patch: Partial<NoteSpec>): void;
  setNoteGeometry(id: string, geo: { x: number; y: number; width?: number; height?: number }): void;
  removeNote(id: string): void;
  relayout(): void;
  applyPatches(patches: SpecPatch[]): void;
  select(id?: string): void;
  setTab(tab: Tab): void;
  setDockOpen(open: boolean): void;
  setScenario(s: string): void;
  setStartOpen(open: boolean): void;
  setImportOpen(open: boolean): void;
  setGlossaryOpen(open: boolean): void;
  setShortcutsOpen(open: boolean): void;
  setTourStep(step: number | null): void;
  setPanels(p: { library?: boolean; inspector?: boolean }): void;
  openQuickAdd(q: QuickAdd | undefined): void;
  runSimulation(): Promise<void>;
  runMatrix(): Promise<void>;
  openMatrixRow(scenario: string): void;
  setPlaySpeed(speed: number): void;
  nextIncident(): void;
  runMonteCarlo(runs: number): Promise<void>;
  runOptimize(headroom?: number): Promise<void>;
  setPlayback(i: number | null): void;
  setPlaying(p: boolean): void;
  undo(): void;
  redo(): void;
}

function emptyAnalysis() {
  return { arch: undefined, analysis: undefined, issues: [] as Issue[] };
}

function analyse(spec: ArchitectureSpec, scenario: string): { arch?: ResolvedArchitecture; issues: Issue[]; analysis?: Analysis } {
  // A blank canvas is a normal state in the studio, not an error (the core model needs at least one component).
  if (Object.keys(spec.components ?? {}).length === 0) return emptyAnalysis();
  const r = resolveArchitecture(spec);
  if (!r.arch) return { issues: r.issues };
  const sc = r.arch.scenarios.has(scenario) ? scenario : "baseline";
  try {
    const peak = analyze(r.arch, { scenario: sc, load: "peak" });
    const avg = analyze(r.arch, { scenario: sc, load: "avg" });
    return { arch: r.arch, issues: r.issues, analysis: { peak, avg, review: review(r.arch, { scenario: sc }), hosting: analyzeHosting(r.arch, { scenario: sc, peak, avg }) } };
  } catch (e) {
    return { arch: r.arch, issues: [...r.issues, { severity: "error", path: "analysis", message: (e as Error).message }] };
  }
}

function flowEnds(f: NonNullable<ArchitectureSpec["flows"]>[number]): Array<{ from: string; to: string }> {
  if (typeof f !== "string") return [{ from: f.from.split(".")[0], to: f.to }];
  const segs = f.split("->").map((s) => s.split(",").map((x) => x.trim().split(".")[0]));
  const out: Array<{ from: string; to: string }> = [];
  for (let i = 0; i < segs.length - 1; i++) for (const a of segs[i]) for (const b of segs[i + 1]) out.push({ from: a, to: b });
  return out;
}

function readHash(): ArchitectureSpec | undefined {
  try {
    const h = location.hash.slice(1);
    if (!h.startsWith("spec=")) return undefined;
    const json = decodeURIComponent(escape(atob(h.slice(5).replace(/-/g, "+").replace(/_/g, "/"))));
    return JSON.parse(json) as ArchitectureSpec;
  } catch {
    return undefined;
  }
}

export function shareUrl(spec: ArchitectureSpec): string {
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(spec)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${location.origin}/studio#spec=${b64}`;
}

export function blankSpec(name = BLANK_NAME): ArchitectureSpec {
  return { name, description: "", components: {}, flows: [] };
}

/** A template's spec, named after the template's display title. */
export function exampleSpec(id: string): ArchitectureSpec | undefined {
  const ex = getExample(id);
  const spec = ex ? parseArchitectureYaml(ex.yaml).spec : undefined;
  return spec && ex ? { ...spec, name: ex.title } : spec;
}

function withLayout(spec: ArchitectureSpec, force = false): ArchitectureSpec {
  const ids = Object.keys(spec.components);
  if (ids.length === 0) return spec;
  if (!force && ids.every((id) => spec.layout?.[id])) return spec;
  return { ...spec, layout: autoLayout(spec, !force) };
}

let analyseTimer: ReturnType<typeof setTimeout> | undefined;

function readPanel(which: "library" | "inspector"): boolean {
  try {
    const v = JSON.parse(localStorage.getItem("preflight-panels") ?? "{}") as { libraryOpen?: boolean; inspectorOpen?: boolean };
    return (which === "library" ? v.libraryOpen : v.inspectorOpen) ?? true;
  } catch {
    return true;
  }
}

export const useStore = create<State>((set, get) => {
  const first = blankSpec();

  /** Applies a new spec: synchronous YAML, debounced analysis. Clears results that no longer match. */
  const applySpec = (spec: ArchitectureSpec, opts: { fromYaml?: boolean; keepHistory?: boolean } = {}) => {
    const prev = get().spec;
    set((s) => ({
      spec,
      yamlText: opts.fromYaml ? s.yamlText : stringifyArchitecture(spec),
      yamlIssues: opts.fromYaml ? s.yamlIssues : [],
      history: opts.keepHistory === false ? s.history : [...s.history.slice(-49), prev],
      future: [],
      sim: undefined,
      mc: undefined,
      matrix: undefined,
      playback: null,
      playing: false,
    }));
    clearTimeout(analyseTimer);
    analyseTimer = setTimeout(() => set(analyse(get().spec, get().scenario)), 120);
  };

  /** Makes `spec` the open design under `id` (no undo history across designs). */
  const open = (id: string, spec: ArchitectureSpec, createdAt: number) => {
    const s = withLayout(spec);
    clearTimeout(analyseTimer);
    setCurrentId(id);
    set({
      designId: id,
      designCreatedAt: createdAt,
      spec: s,
      yamlText: stringifyArchitecture(s),
      yamlIssues: [],
      history: [],
      future: [],
      selected: undefined,
      opt: undefined,
      sim: undefined,
      mc: undefined,
      matrix: undefined,
      playback: null,
      playing: false,
      scenario: "baseline",
      error: undefined,
      quickAdd: undefined,
      startOpen: false,
      ...analyse(s, "baseline"),
      fitNonce: get().fitNonce + 1,
    });
  };

  return {
    spec: first,
    yamlText: stringifyArchitecture(first),
    yamlIssues: [],
    ...emptyAnalysis(),
    scenario: "baseline",
    tab: "simulate",
    dockOpen: false,
    simRunning: false,
    mcRunning: false,
    optRunning: false,
    playback: null,
    playing: false,
    history: [],
    future: [],
    fitNonce: 0,
    paletteOpen: false,
    booted: false,
    saveFailed: false,
    startOpen: false,
    importOpen: false,
    glossaryOpen: false,
    shortcutsOpen: false,
    tourStep: null,
    playSpeed: PLAY_SPEEDS[1],
    libraryOpen: readPanel("library"),
    inspectorOpen: readPanel("inspector"),

    boot() {
      const params = new URLSearchParams(location.search);
      const fromHash = readHash();
      const template = params.get("template");
      const fresh = params.get("new");
      const clean = () => history.replaceState(null, "", "/studio");
      if (fromHash) {
        get().newDesign({ spec: fromHash });
        clean();
      } else if (template && exampleSpec(template)) {
        get().newDesign({ spec: exampleSpec(template) });
        clean();
      } else if (fresh === "blank") {
        get().newDesign();
        clean();
      } else {
        const cur = getCurrentId();
        const d = (cur ? getDesign(cur) : undefined) ?? listDesigns()[0];
        if (d) open(d.id, d.spec, d.createdAt);
        else set({ startOpen: true });
        if (location.search || location.hash) clean();
      }
      set({ booted: true });
    },
    newDesign(opts = {}) {
      const spec = opts.spec ? cloneSpec(opts.spec) : blankSpec(opts.name);
      if (opts.name) spec.name = opts.name;
      const id = newDesignId();
      const now = Date.now();
      open(id, withLayout(spec, !opts.spec?.layout), now);
      putDesign({ id, name: spec.name, createdAt: now, updatedAt: now, spec: get().spec });
    },
    openDesign(id) {
      const d = getDesign(id);
      if (!d) {
        set({ error: "That design is no longer in this browser." });
        return;
      }
      open(d.id, d.spec, d.createdAt);
    },
    renameDesign(name) {
      const n = name.trim();
      if (!n || n === get().spec.name) return;
      get().commit((s) => ({ ...s, name: n }));
    },
    duplicateDesign() {
      const s = get().spec;
      get().newDesign({ spec: { ...cloneSpec(s), name: `${s.name} (copy)` } });
    },
    deleteDesign(id) {
      removeDesign(id);
      if (get().designId !== id) return;
      const next = listDesigns()[0];
      if (next) open(next.id, next.spec, next.createdAt);
      else {
        set({ designId: undefined, spec: blankSpec(), yamlText: stringifyArchitecture(blankSpec()), history: [], future: [], selected: undefined, ...emptyAnalysis(), startOpen: true });
      }
    },
    loadSpec(spec, opts = {}) {
      const s = withLayout(spec, opts.relayout);
      set({ selected: undefined, opt: undefined, scenario: "baseline", error: undefined });
      applySpec(s, { keepHistory: opts.keepHistory ?? true });
      set({ ...analyse(s, "baseline"), fitNonce: get().fitNonce + 1 });
    },
    setYamlText(text) {
      const r = parseArchitectureYaml(text);
      set({ yamlText: text, yamlIssues: r.issues });
      if (r.spec && r.arch) {
        const spec = { ...r.spec, layout: { ...(get().spec.layout ?? {}), ...(r.spec.layout ?? {}) } };
        applySpec(withLayout(spec), { fromYaml: true });
      }
    },
    commit(mutator) {
      applySpec(mutator(cloneSpec(get().spec)));
    },
    setParam(id, key, value) {
      get().commit((s) => {
        const c = s.components[id];
        if (!c) return s;
        const params = { ...(c.params ?? {}) };
        if (value === undefined || value === "") delete params[key];
        else params[key] = value;
        c.params = params;
        return s;
      });
    },
    setComponentField(id, field, value) {
      get().commit((s) => {
        const c = s.components[id];
        if (!c) return s;
        if (value === undefined || value === "") delete c[field];
        else c[field] = value;
        return s;
      });
    },
    setHost(id, host) {
      get().commit((s) => {
        const c = s.components[id];
        if (!c) return s;
        if (c.params && "host" in c.params) delete c.params.host;
        if (host) c.host = host;
        else delete c.host;
        return s;
      });
    },
    setPaletteOpen(open) {
      set({ paletteOpen: open });
    },
    setData(id, data) {
      get().commit((s) => {
        const c = s.components[id];
        if (c) c.data = data;
        return s;
      });
    },
    addComponent(type, pos) {
      const preset = getPreset(type);
      const t = getComponentType(preset ? preset.type : type);
      // ids: "aws.msk" → msk, "confluent.standard" → confluent_standard, "stream.kafka" → kafka.
      const parts = type.split(".");
      const raw = preset ? (/^(aws|gcp|azure|anthropic)$/.test(parts[0]) && parts.length > 1 ? parts.slice(1).join("_") : parts.join("_")) : (parts[1] ?? "component");
      const base = raw.replace(/[^a-z0-9_]/gi, "_").replace(/^([^a-z])/i, "c_$1");
      let id = base;
      for (let i = 2; get().spec.components[id]; i++) id = `${base}_${i}`;
      const empty = Object.keys(get().spec.components).length === 0;
      get().commit((s) => {
        s.components[id] = { type, label: preset?.title ?? t?.title ?? id };
        s.layout = { ...(s.layout ?? {}), [id]: pos ?? { x: 120 + Math.random() * 200, y: 120 + Math.random() * 200 } };
        return s;
      });
      set({ selected: id, ...(empty ? { fitNonce: get().fitNonce + 1 } : {}) });
      return id;
    },
    removeComponent(id) {
      get().commit((s) => applyPatches(s, [{ op: "removeComponent", id }]));
      if (get().selected === id) set({ selected: undefined });
    },
    renameComponent(id, next) {
      if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(next) || get().spec.components[next]) return;
      get().commit((s) => {
        const comps: ArchitectureSpec["components"] = {};
        for (const [k, v] of Object.entries(s.components)) comps[k === id ? next : k] = v;
        s.components = comps;
        for (const c of Object.values(s.components)) {
          for (const [k, v] of Object.entries(c.params ?? {})) if (v === id) c.params![k] = next;
          if (c.host === id) c.host = next;
        }
        const rename = (x: string) => x.replace(new RegExp(`(^|[\\s,>])${id}(?=\\.|\\s|,|$)`, "g"), `$1${next}`);
        s.flows = (s.flows ?? []).map((f) => (typeof f === "string" ? rename(f) : { ...f, from: f.from.replace(new RegExp(`^${id}(?=\\.|$)`), next), to: f.to === id ? next : f.to }));
        for (const slo of Object.values(s.slos ?? {})) for (const k of ["from", "to", "target"] as const) if (slo[k] === id) slo[k] = next;
        if (s.layout?.[id]) {
          s.layout[next] = s.layout[id];
          delete s.layout[id];
        }
        return s;
      });
      set({ selected: next });
    },
    addFlow(from, port, to) {
      if (from === to) return;
      const exists = (get().spec.flows ?? []).some((f) => flowEnds(f).some((e) => e.from === from && e.to === to));
      if (exists) return;
      get().commit((s) => {
        s.flows = [...(s.flows ?? []), `${from}${port && port !== "out" ? `.${port}` : ""} -> ${to}`];
        return s;
      });
    },
    removeFlow(from, to) {
      get().commit((s) => applyPatches(s, [{ op: "removeFlow", from, to }]));
    },
    setPosition(id, pos) {
      const s = get().spec;
      set({ spec: { ...s, layout: { ...(s.layout ?? {}), [id]: { x: Math.round(pos.x), y: Math.round(pos.y) } } } });
      set({ yamlText: stringifyArchitecture(get().spec) });
    },
    addNote(pos, text = "") {
      const notes = get().spec.notes ?? {};
      let n = Object.keys(notes).length + 1;
      while (notes[`note${n}`]) n++;
      const id = `note${n}`;
      get().commit((s) => ({ ...s, notes: { ...(s.notes ?? {}), [id]: { text, x: Math.round(pos.x), y: Math.round(pos.y), width: 200, height: 120, color: "yellow" } } }));
      set({ selected: id });
      return id;
    },
    updateNote(id, patch) {
      if (!get().spec.notes?.[id]) return;
      get().commit((s) => ({ ...s, notes: { ...s.notes, [id]: { ...s.notes![id], ...patch } } }));
    },
    setNoteGeometry(id, geo) {
      const s = get().spec;
      const n = s.notes?.[id];
      if (!n) return;
      const next = { ...n, x: Math.round(geo.x), y: Math.round(geo.y), ...(geo.width ? { width: Math.round(geo.width) } : {}), ...(geo.height ? { height: Math.round(geo.height) } : {}) };
      set({ spec: { ...s, notes: { ...s.notes, [id]: next } } });
      set({ yamlText: stringifyArchitecture(get().spec) });
    },
    removeNote(id) {
      if (!get().spec.notes?.[id]) return;
      get().commit((s) => {
        const notes = { ...(s.notes ?? {}) };
        delete notes[id];
        return { ...s, notes: Object.keys(notes).length ? notes : undefined };
      });
      if (get().selected === id) set({ selected: undefined });
    },
    relayout() {
      applySpec(withLayout({ ...get().spec, layout: undefined }, true));
      set({ fitNonce: get().fitNonce + 1 });
    },
    applyPatches(patches) {
      try {
        get().commit((s) => applyPatches(s, patches));
        const ids = [...new Set(patches.map((p) => ("component" in p ? p.component : "id" in p ? p.id : undefined)).filter((x): x is string => !!x))];
        if (ids.length) set({ flash: { ids, nonce: (get().flash?.nonce ?? 0) + 1 } });
        // New components get a position next to their neighbours.
        const s = get().spec;
        if (Object.keys(s.components).some((id) => !s.layout?.[id])) applySpec(withLayout(s), { keepHistory: false });
      } catch (e) {
        set({ error: (e as Error).message });
      }
    },
    select(id) {
      set({ selected: id });
    },
    setTab(tab) {
      set({ tab, dockOpen: true });
    },
    setDockOpen(open) {
      set({ dockOpen: open });
    },
    setScenario(scenario) {
      set({ scenario, sim: undefined, mc: undefined, playback: null, playing: false });
      set(analyse(get().spec, scenario));
    },
    setStartOpen(startOpen) {
      set({ startOpen });
    },
    setImportOpen(importOpen) {
      set({ importOpen });
    },
    setGlossaryOpen(glossaryOpen) {
      set({ glossaryOpen });
    },
    setShortcutsOpen(shortcutsOpen) {
      set({ shortcutsOpen });
    },
    setTourStep(tourStep) {
      // The tour points at both side panels, so make sure they are visible.
      set({ tourStep, ...(tourStep !== null ? { startOpen: false, paletteOpen: false, libraryOpen: true, inspectorOpen: true } : {}) });
    },
    setPanels(p) {
      const next = { libraryOpen: p.library ?? get().libraryOpen, inspectorOpen: p.inspector ?? get().inspectorOpen };
      try {
        localStorage.setItem("preflight-panels", JSON.stringify(next));
      } catch {
        /* private mode */
      }
      set(next);
    },
    openQuickAdd(quickAdd) {
      set({ quickAdd });
    },
    async runSimulation() {
      if (!get().arch) return;
      set({ simRunning: true, error: undefined });
      try {
        const sim = await runInWorker<SimResult>({ kind: "simulate", spec: get().spec, scenario: get().scenario });
        // Replay from the start: the canvas plays the day back, then shows the verdict.
        set({ sim, simRunning: false, playback: 0, playing: true, tab: "simulate", dockOpen: true });
      } catch (e) {
        set({ simRunning: false, error: (e as Error).message });
      }
    },
    async runMatrix() {
      const arch = get().arch;
      if (!arch || get().matrix?.running) return;
      const scenarios = [...arch.scenarios.values()].filter((sc) => sc.name !== "growth");
      const spec = get().spec;
      set({ matrix: { rows: [], running: true, progress: [0, scenarios.length] }, tab: "matrix", dockOpen: true, error: undefined });
      const rows: MatrixRow[] = [];
      try {
        for (const sc of scenarios) {
          const sim = await runInWorker<SimResult>({ kind: "simulate", spec, scenario: sc.name });
          if (get().spec !== spec) return; // the design changed meanwhile
          rows.push(matrixRow(sc.name, sc.description, sim));
          set({ matrix: { rows: [...rows], running: rows.length < scenarios.length, progress: [rows.length, scenarios.length] } });
        }
      } catch (e) {
        set({ matrix: { rows, running: false, progress: [rows.length, scenarios.length] }, error: (e as Error).message });
      }
    },
    openMatrixRow(scenario) {
      const row = get().matrix?.rows.find((r) => r.scenario === scenario);
      if (!row) return;
      const matrix = get().matrix;
      get().setScenario(scenario);
      set({ matrix, sim: row.sim, playback: 0, playing: true, tab: "simulate", dockOpen: true });
    },
    setPlaySpeed(playSpeed) {
      set({ playSpeed });
    },
    nextIncident() {
      const { sim, playback } = get();
      if (!sim) return;
      const now = sim.series.t[playback ?? 0] ?? 0;
      const next = sim.events.find((e) => e.t > now + 1 && e.severity !== "info") ?? sim.events.find((e) => e.t > now + 1);
      if (!next) return;
      const i = sim.series.t.findIndex((t) => t >= next.t);
      set({ playback: i < 0 ? sim.series.t.length - 1 : i, playing: false });
    },
    async runMonteCarlo(runs) {
      if (!get().arch) return;
      set({ mcRunning: true, mcProgress: [0, runs], error: undefined });
      try {
        const mc = await runInWorker<MonteCarloResult>({ kind: "montecarlo", spec: get().spec, scenario: get().scenario, runs }, (d, t) => set({ mcProgress: [d, t] }));
        set({ mc, mcRunning: false, sim: mc.representative, playback: mc.representative.series.t.length - 1 });
      } catch (e) {
        set({ mcRunning: false, error: (e as Error).message });
      }
    },
    async runOptimize(headroom) {
      set({ optRunning: true, error: undefined });
      try {
        const opt = await runInWorker<OptimizeResult>({ kind: "optimize", spec: get().spec, scenario: get().scenario, headroom, verifyRuns: 6 });
        set({ opt, optRunning: false });
      } catch (e) {
        set({ optRunning: false, error: (e as Error).message });
      }
    },
    setPlayback(i) {
      set({ playback: i });
    },
    setPlaying(p) {
      set({ playing: p });
    },
    undo() {
      const { history, spec, future } = get();
      const prev = history[history.length - 1];
      if (!prev) return;
      set({ history: history.slice(0, -1), future: [spec, ...future] });
      applySpec(prev, { keepHistory: false });
      set({ future: [spec, ...future] });
    },
    redo() {
      const { future, spec, history } = get();
      const next = future[0];
      if (!next) return;
      applySpec(next, { keepHistory: false });
      set({ future: future.slice(1), history: [...history, spec] });
    },
  };
});

// ------------------------------------------------------------------ autosave
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function saveNow() {
  clearTimeout(saveTimer);
  const s = useStore.getState();
  if (!s.booted || !s.designId) return;
  const ok = putDesign({ id: s.designId, name: s.spec.name, createdAt: s.designCreatedAt ?? Date.now(), updatedAt: Date.now(), spec: s.spec });
  if (ok === s.saveFailed) useStore.setState({ saveFailed: !ok });
}

useStore.subscribe((s, prev) => {
  if (!s.booted || !s.designId) return;
  if (s.spec === prev.spec) return;
  if (s.designId !== prev.designId) return; // just opened: nothing changed yet
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
});

window.addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && saveNow());

export { EXAMPLES };
