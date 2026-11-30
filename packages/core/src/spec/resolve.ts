import { isPriceRef, listPresets, priceOf, profileOf, resolveTypeRef, suggestComponentType, type PresetParam } from "../catalog";
import { selfHostProfile } from "../catalog/selfhost";
import { EUR_USD } from "../catalog/hostplans";
import type { ComponentType, ParamDef, ParamValue, Params } from "../catalog";
import { parseByteRate, parseDuration, parseNumber, parseRate, parseRatio, parseSize, parseTimeOfDay, UnitError } from "../units";
import { architectureSchema } from "./schema";
import type {
  ArchitectureSpec,
  ComponentSpec,
  DataClass,
  Distribution,
  FlowObject,
  IncidentSpec,
  Issue,
  RawParamValue,
  ResolvedArchitecture,
  ResolvedComponent,
  ResolvedFlow,
  ResolvedIncident,
  ResolvedScenario,
  ResolvedSettings,
  ResolvedSlo,
  ResolvedTraffic,
  ScenarioSpec,
  SloSpec,
  TrafficSpec,
  UncertainParam,
} from "./types";

export class SpecError extends Error {
  constructor(public readonly issues: Issue[]) {
    super(issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`).join("\n") || "Invalid architecture");
  }
}

const ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

export interface ResolveResult {
  arch?: ResolvedArchitecture;
  issues: Issue[];
}

/** Validates and resolves a spec object. Never throws: errors are returned as issues. */
export function resolveArchitecture(input: unknown): ResolveResult {
  const issues: Issue[] = [];
  const parsed = architectureSchema.safeParse(input);
  if (!parsed.success) {
    for (const iss of parsed.error.issues) {
      issues.push({ severity: "error", path: iss.path.join(".") || "(root)", message: friendlyZod(iss) });
    }
    return { issues };
  }
  const spec = parsed.data as ArchitectureSpec;
  const settings = resolveSettings(spec, issues);

  const components: ResolvedComponent[] = [];
  const byId = new Map<string, ResolvedComponent>();
  for (const [id, cs] of Object.entries(spec.components)) {
    if (!ID_RE.test(id)) {
      issues.push({ severity: "error", path: `components.${id}`, message: "Component ids must start with a letter and contain only letters, digits, _ or -" });
      continue;
    }
    const rc = resolveComponent(id, cs, settings, issues);
    if (rc) {
      components.push(rc);
      byId.set(id, rc);
    }
  }
  if (Object.keys(spec.components).length === 0) {
    issues.push({ severity: "error", path: "components", message: "An architecture needs at least one component" });
  }

  // Reference params (warehouse, orchestrator) must point to the right family.
  for (const c of components) {
    for (const def of c.type.params) {
      if (def.kind !== "ref") continue;
      const ref = c.params[def.key];
      if (typeof ref !== "string" || ref === "") continue;
      const target = byId.get(ref);
      if (!target) {
        issues.push({ severity: "error", path: `components.${c.id}.params.${def.key}`, message: `References unknown component "${ref}"` });
      } else if (def.refFamily && !def.refFamily.includes(target.type.family)) {
        issues.push({
          severity: "error",
          path: `components.${c.id}.params.${def.key}`,
          message: `"${ref}" is a ${target.type.family}, expected ${def.refFamily.join(" or ")}`,
        });
      }
    }
  }

  // Placement on servers: the target must be a server, and the component must be self-hostable.
  for (const c of components) {
    if (!c.host) continue;
    const path = `components.${c.id}.host`;
    const target = byId.get(c.host);
    if (!target) continue; // reported by the ref check above
    if (!target.type.model.host) {
      issues.push({ severity: "error", path, message: `"${c.host}" is a ${target.type.title}, not a server (use a hosting.server product such as hetzner.cloud_cx)` });
    } else if (!c.profile) {
      issues.push({
        severity: "error",
        path,
        message: `${c.preset?.title ?? c.type.title} is a managed service and cannot run on a server. Use a self-hosted product instead${selfHostedAlternative(c) ? ` (e.g. "${selfHostedAlternative(c)}")` : ""}.`,
      });
    }
  }

  // Derived defaults (a backup's data size from the database it protects...).
  const lookup = (id: string) => {
    const t = byId.get(id);
    return t ? { typeId: t.typeId, params: t.params, type: t.type, prices: t.prices } : undefined;
  };
  for (const c of components) {
    for (const def of c.type.params) {
      if (!def.derive || c.explicit.includes(def.key)) continue;
      if (c.preset?.params && Object.prototype.hasOwnProperty.call(c.preset.params, def.key)) continue;
      try {
        const v = def.derive(c.params, lookup);
        if (v !== undefined && !(typeof v === "number" && !Number.isFinite(v))) c.params[def.key] = v;
      } catch {
        /* derivation is best-effort */
      }
    }
  }

  const flows = resolveFlows(spec, byId, issues);
  validateTopology(components, flows, issues);
  const slos = resolveSlos(spec, byId, flows, issues);
  const scenarios = resolveScenarios(spec, settings, byId, issues);

  if (issues.some((i) => i.severity === "error")) return { issues };
  return {
    arch: {
      name: spec.name,
      description: spec.description,
      settings,
      components,
      byId,
      flows,
      slos,
      scenarios,
      spec,
      issues,
    },
    issues,
  };
}

/** A self-hosted product with the same behaviour model, for error messages. */
function selfHostedAlternative(c: ResolvedComponent): string | undefined {
  return listPresets().find((p) => p.type === c.typeId && p.cloud === "self" && profileOf(p.id))?.id;
}

/** Resolves or throws a SpecError listing every problem. */
export function loadArchitecture(input: unknown): ResolvedArchitecture {
  const r = resolveArchitecture(input);
  if (!r.arch) throw new SpecError(r.issues);
  return r.arch;
}

function friendlyZod(iss: { code: string; message: string; path: PropertyKey[]; keys?: string[] }): string {
  if (iss.code === "unrecognized_keys" && iss.keys) return `Unknown field(s): ${iss.keys.join(", ")}`;
  return iss.message;
}

function resolveSettings(spec: ArchitectureSpec, issues: Issue[]): ResolvedSettings {
  const s = spec.settings ?? {};
  const settings: ResolvedSettings = {
    currency: (s.currency ?? "USD").toUpperCase(),
    // One EUR/USD rate for the whole tool: EUR-priced providers (Hetzner, OVHcloud) are converted with it too.
    fx: s.fx ?? (s.currency && s.currency.toUpperCase() === "EUR" ? 1 / EUR_USD : 1),
    region: s.region ?? "us-east-1",
    horizon: 86400,
    tick: 0,
    seed: s.seed ?? 42,
    headroom: 0.8,
    labourRate: s.labourRate ?? s.prices?.["labour.hour"] ?? 0,
    units: {},
    prices: { ...(s.prices ?? {}) },
  };
  for (const [k, v] of Object.entries(s.units ?? {})) {
    guard(issues, `settings.units.${k}`, () => {
      const n = parseNumber(v, `units.${k}`);
      if (n > 0) settings.units[k] = n;
    });
  }
  if (s.labourRate !== undefined) settings.prices["labour.hour"] = s.labourRate;
  guard(issues, "settings.horizon", () => {
    if (s.horizon !== undefined) settings.horizon = Math.max(60, parseDuration(s.horizon));
  });
  guard(issues, "settings.tick", () => {
    if (s.tick !== undefined && s.tick !== "auto") settings.tick = parseDuration(s.tick);
  });
  guard(issues, "settings.headroom", () => {
    if (s.headroom !== undefined) settings.headroom = Math.min(1, Math.max(0.1, parseRatio(s.headroom)));
  });
  return settings;
}

function guard(issues: Issue[], path: string, fn: () => void): void {
  try {
    fn();
  } catch (e) {
    issues.push({ severity: "error", path, message: e instanceof Error ? e.message : String(e) });
  }
}

export function isEuRegion(region: string): boolean {
  return /^(eu|europe)/i.test(region) || /^(eu-|europe-)/i.test(region) || region.toLowerCase() === "eu";
}

function resolveComponent(id: string, cs: ComponentSpec, settings: ResolvedSettings, issues: Issue[]): ResolvedComponent | undefined {
  const ref = resolveTypeRef(cs.type);
  if (!ref) {
    const hint = suggestComponentType(cs.type);
    issues.push({
      severity: "error",
      path: `components.${id}.type`,
      message: `Unknown component type "${cs.type}"${hint ? ` (did you mean "${hint}"?)` : ""}. Run "preflight catalog" to list types and products.`,
    });
    return undefined;
  }
  const { type, preset } = ref;
  // Product presets layer defaults (and vendor prices) over the base type; spec params still win.
  const presetParams: Record<string, PresetParam> = preset?.params ?? {};
  const presetValue = (v: PresetParam): RawParamValue => (isPriceRef(v) ? priceOf(v.price, settings.prices) * (v.times ?? 1) : v);
  let prices = settings.prices;
  if (preset?.prices) {
    prices = { ...settings.prices };
    for (const [base, vendor] of Object.entries(preset.prices)) prices[base] = priceOf(vendor, settings.prices);
  }
  const params: Params = {};
  const explicit: string[] = [];
  const distributions: Record<string, Distribution> = {};
  const raw: Record<string, RawParamValue> = { ...(cs.params ?? {}) };
  if (cs.host !== undefined && raw.host === undefined) raw.host = cs.host;
  const profile = selfHostProfile(type.type, preset?.id, preset?.cloud, type.selfHost);
  const known = new Set(type.params.map((p) => p.key));
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) {
      const close = [...known].find((k) => k.toLowerCase() === key.toLowerCase());
      issues.push({
        severity: "warning",
        path: `components.${id}.params.${key}`,
        message: `Unknown parameter for ${type.type}${close ? ` (did you mean "${close}"?)` : ""}; it is ignored`,
      });
    }
  }
  for (const def of type.params) {
    const has = Object.prototype.hasOwnProperty.call(raw, def.key);
    const path = `components.${id}.params.${def.key}`;
    try {
      const fallback = Object.prototype.hasOwnProperty.call(presetParams, def.key) ? presetValue(presetParams[def.key]) : def.default;
      const r = has ? resolveParamValue(def, raw[def.key]) : resolveParamValue(def, fallback);
      if (r.value !== undefined) params[def.key] = r.value;
      if (has) explicit.push(def.key);
      if (r.dist) distributions[def.key] = r.dist;
      else if (!has && def.uncertainty && typeof r.value === "number" && r.value > 0) {
        distributions[def.key] = { kind: "lognormal", median: r.value, cv: def.uncertainty };
      }
      if (typeof r.value === "number") {
        if (def.min !== undefined && r.value < def.min) issues.push({ severity: "error", path, message: `Must be ≥ ${def.min} (got ${r.value})` });
        if (def.max !== undefined && r.value > def.max) issues.push({ severity: "error", path, message: `Must be ≤ ${def.max} (got ${r.value})` });
      }
    } catch (e) {
      issues.push({ severity: "error", path, message: e instanceof Error ? e.message : String(e) });
    }
  }
  // Self-run products default to a realistic monthly ops effort (priced only when settings.labourRate is set).
  if (profile && !explicit.includes("opsHours") && !Object.prototype.hasOwnProperty.call(presetParams, "opsHours") && (preset?.cloud === "self" || (typeof params.host === "string" && params.host !== ""))) {
    if (type.params.some((d) => d.key === "opsHours")) params.opsHours = profile.opsHours;
  }
  const data = cs.data ?? {};
  let retention: number | undefined;
  if (data.retention !== undefined) {
    try {
      retention = parseDuration(data.retention);
    } catch (e) {
      issues.push({ severity: "error", path: `components.${id}.data.retention`, message: (e as Error).message });
    }
  }
  return {
    id,
    label: cs.label ?? id,
    typeId: type.type,
    type,
    typeRef: cs.type,
    preset,
    prices,
    params,
    explicit,
    distributions,
    data: {
      classification: (data.classification ?? "internal") as DataClass,
      residency: data.residency,
      retention,
      contains: data.contains ?? [],
    },
    region: cs.region ?? settings.region,
    az: cs.az,
    azs: cs.azs ?? (cs.az ? 1 : 3),
    host: typeof params.host === "string" && params.host !== "" ? params.host : undefined,
    profile,
    resourceIds: cs.resourceIds ?? [],
    tags: cs.tags ?? {},
    notes: cs.notes,
  };
}

export function parseParamScalar(def: ParamDef, v: unknown): ParamValue | undefined {
  if (v === undefined || v === null) return undefined;
  const label = `${def.label}`;
  switch (def.kind) {
    case "number":
      return parseNumber(v, label);
    case "integer":
      return Math.round(parseNumber(v, label));
    case "rate":
      return parseRate(v, label);
    case "byteRate":
      return parseByteRate(v, label);
    case "size":
      return parseSize(v, label);
    case "duration":
      return parseDuration(v, label);
    case "ratio":
      return parseRatio(v, label);
    case "time":
      return parseTimeOfDay(v, label);
    case "boolean":
      if (typeof v === "boolean") return v;
      if (v === "true" || v === "yes") return true;
      if (v === "false" || v === "no") return false;
      throw new UnitError(`${label}: expected true/false`);
    case "enum": {
      const s = String(v);
      if (!def.options || def.options.includes(s)) return s;
      const ci = def.options.find((o) => o.toLowerCase() === s.toLowerCase());
      if (ci) return ci;
      throw new UnitError(`${label}: "${s}" is not one of ${def.options.join(", ")}`);
    }
    case "string":
    case "ref":
      return String(v);
  }
}

function resolveParamValue(def: ParamDef, raw: RawParamValue | ParamValue | undefined): { value?: ParamValue; dist?: Distribution } {
  if (raw !== null && typeof raw === "object") {
    const u = raw as UncertainParam;
    const numeric = ["number", "integer", "rate", "byteRate", "size", "duration", "ratio"].includes(def.kind);
    if (!numeric) throw new UnitError(`${def.label}: uncertainty is only supported on numeric parameters`);
    const value = parseParamScalar(def, u.value ?? u.mode) as number | undefined;
    if (u.low !== undefined || u.high !== undefined) {
      const low = parseParamScalar(def, u.low ?? value) as number;
      const high = parseParamScalar(def, u.high ?? value) as number;
      const mode = (parseParamScalar(def, u.mode ?? u.value) as number | undefined) ?? (low + high) / 2;
      if (!(low <= mode && mode <= high)) throw new UnitError(`${def.label}: need low ≤ mode ≤ high`);
      return { value: mode, dist: u.calibrated ? undefined : { kind: "triangular", low, mode, high } };
    }
    if (value === undefined) throw new UnitError(`${def.label}: provide value, or low/mode/high`);
    if (u.uncertainty !== undefined && !u.calibrated) {
      const cv = parseRatio(u.uncertainty);
      if (cv > 0) return { value, dist: { kind: "lognormal", median: value, cv } };
    }
    return { value };
  }
  return { value: parseParamScalar(def, raw) };
}

// ------------------------------------------------------------------ flows

/** Parses "a -> b", "a.errors -> dlq", chains "a -> b -> c" and fan-outs "a -> b, c". */
export function parseFlowString(s: string): Array<{ from: string; port: string; to: string }> {
  const segments = s.split("->").map((seg) => seg.split(",").map((x) => x.trim()).filter(Boolean));
  if (segments.length < 2 || segments.some((seg) => seg.length === 0)) throw new Error(`Invalid flow "${s}" (expected "from -> to")`);
  const out: Array<{ from: string; port: string; to: string }> = [];
  for (let i = 0; i < segments.length - 1; i++) {
    for (const left of segments[i]) {
      const [from, port = "out"] = left.split(".");
      for (const right of segments[i + 1]) {
        const to = right.split(".")[0];
        out.push({ from, port, to });
      }
    }
  }
  return out;
}

function resolveFlows(spec: ArchitectureSpec, byId: Map<string, ResolvedComponent>, issues: Issue[]): ResolvedFlow[] {
  const flows: ResolvedFlow[] = [];
  const seen = new Set<string>();
  (spec.flows ?? []).forEach((f, i) => {
    const path = `flows[${i}]`;
    let base: Array<{ from: string; port: string; to: string }>;
    let obj: FlowObject | undefined;
    try {
      if (typeof f === "string") base = parseFlowString(f);
      else {
        obj = f;
        const [from, port = "out"] = f.from.split(".");
        base = [{ from, port, to: f.to }];
      }
    } catch (e) {
      issues.push({ severity: "error", path, message: (e as Error).message });
      return;
    }
    for (const b of base) {
      const src = byId.get(b.from);
      const dst = byId.get(b.to);
      if (!src) issues.push({ severity: "error", path, message: `Unknown component "${b.from}"` });
      if (!dst) issues.push({ severity: "error", path, message: `Unknown component "${b.to}"` });
      if (!src || !dst) continue;
      if (b.from === b.to) {
        issues.push({ severity: "error", path, message: `Flow from "${b.from}" to itself` });
        continue;
      }
      if (b.port !== "out" && !src.type.ports.includes(b.port)) {
        issues.push({
          severity: "error",
          path,
          message: `${src.type.type} has no "${b.port}" port (available: out${src.type.ports.length ? ", " + src.type.ports.join(", ") : ""})`,
        });
        continue;
      }
      if (dst.type.kind === "source") {
        issues.push({ severity: "error", path, message: `"${b.to}" is a source and cannot receive data` });
        continue;
      }
      if (src.type.kind === "pool" || dst.type.kind === "pool") {
        issues.push({
          severity: "error",
          path,
          message: `Warehouses and orchestrators are not part of the data path; reference them with the "warehouse"/"orchestrator" params instead`,
        });
        continue;
      }
      const id = `${b.from}${b.port !== "out" ? "." + b.port : ""}->${b.to}`;
      if (seen.has(id)) {
        issues.push({ severity: "warning", path, message: `Duplicate flow ${id} ignored` });
        continue;
      }
      seen.add(id);
      let fraction = 1;
      let latency = 0;
      try {
        if (obj?.fraction !== undefined) fraction = parseRatio(obj.fraction);
        if (obj?.latency !== undefined) latency = parseDuration(obj.latency);
      } catch (e) {
        issues.push({ severity: "error", path, message: (e as Error).message });
      }
      const crossRegion = obj?.crossRegion ?? src.region !== dst.region;
      const crossAz = obj?.crossAz ?? (!crossRegion && !!src.az && !!dst.az && src.az !== dst.az);
      flows.push({
        id,
        from: b.from,
        port: b.port,
        to: b.to,
        fraction,
        weight: obj?.weight ?? 1,
        latency: latency + (crossRegion ? 0.07 : 0),
        crossAz,
        crossRegion,
        label: obj?.label,
      });
    }
  });
  return flows;
}

function validateTopology(components: ResolvedComponent[], flows: ResolvedFlow[], issues: Issue[]): void {
  const inbound = new Map<string, number>();
  const outbound = new Map<string, number>();
  for (const f of flows) {
    inbound.set(f.to, (inbound.get(f.to) ?? 0) + 1);
    if (f.port === "out") outbound.set(f.from, (outbound.get(f.from) ?? 0) + 1);
  }
  // Components referenced by another's params (backup destinations, warehouses) are used, not orphaned.
  const referenced = new Set<string>();
  for (const c of components) for (const d of c.type.params) if (d.kind === "ref" && typeof c.params[d.key] === "string" && c.params[d.key]) referenced.add(c.params[d.key] as string);
  for (const c of components) {
    const k = c.type.kind;
    if (k === "pool") continue;
    // Backups read their data through a reference, not a flow.
    if (c.type.family === "ops") continue;
    if (k !== "source" && !inbound.get(c.id) && !referenced.has(c.id)) {
      issues.push({ severity: "warning", path: `components.${c.id}`, message: "Receives no data (no inbound flow)" });
    }
    if (k === "source" && !outbound.get(c.id)) {
      issues.push({ severity: "warning", path: `components.${c.id}`, message: "Source data goes nowhere (no outbound flow)" });
    }
    if ((k === "server" || k === "batch") && !outbound.get(c.id) && c.type.family !== "storage" && c.type.family !== "serving") {
      issues.push({ severity: "info", path: `components.${c.id}`, message: "Has no outbound flow: its output is treated as delivered" });
    }
    const pool = c.type.model.batch?.poolParam ?? c.type.model.queries?.poolParam;
    if (pool && c.type.kind === "batch" && !c.params[pool]) {
      issues.push({ severity: "error", path: `components.${c.id}.params.${pool}`, message: `${c.type.title} needs a "${pool}" reference` });
    }
  }
  if (hasCycle(components.map((c) => c.id), flows)) {
    issues.push({ severity: "warning", path: "flows", message: "Flows contain a cycle; data on the cycle is delayed by one tick per loop" });
  }
}

function hasCycle(ids: string[], flows: ResolvedFlow[]): boolean {
  const adj = new Map<string, string[]>();
  for (const id of ids) adj.set(id, []);
  for (const f of flows) adj.get(f.from)?.push(f.to);
  const state = new Map<string, number>();
  const visit = (n: string): boolean => {
    state.set(n, 1);
    for (const m of adj.get(n) ?? []) {
      const s = state.get(m) ?? 0;
      if (s === 1) return true;
      if (s === 0 && visit(m)) return true;
    }
    state.set(n, 2);
    return false;
  };
  return ids.some((id) => (state.get(id) ?? 0) === 0 && visit(id));
}

// ------------------------------------------------------------------ SLOs

const PERCENTILES: Record<string, number> = { p50: 0.5, p75: 0.75, p90: 0.9, p95: 0.95, p99: 0.99, "p99.9": 0.999, p999: 0.999 };

function reachable(from: string, to: string, flows: ResolvedFlow[]): boolean {
  const adj = new Map<string, string[]>();
  for (const f of flows) adj.set(f.from, [...(adj.get(f.from) ?? []), f.to]);
  const stack = [from];
  const seen = new Set<string>();
  while (stack.length) {
    const n = stack.pop()!;
    if (n === to) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(adj.get(n) ?? []));
  }
  return false;
}

function resolveSlos(spec: ArchitectureSpec, byId: Map<string, ResolvedComponent>, flows: ResolvedFlow[], issues: Issue[]): ResolvedSlo[] {
  const out: ResolvedSlo[] = [];
  for (const [name, s] of Object.entries(spec.slos ?? {})) {
    const path = `slos.${name}`;
    try {
      out.push(resolveSlo(name, s, byId, flows, issues, path));
    } catch (e) {
      issues.push({ severity: "error", path, message: (e as Error).message });
    }
  }
  return out;
}

function needComponent(byId: Map<string, ResolvedComponent>, id: string | undefined, what: string): string {
  if (!id) throw new Error(`Missing "${what}"`);
  if (!byId.has(id)) throw new Error(`Unknown component "${id}" in "${what}"`);
  return id;
}

function resolveSlo(name: string, s: SloSpec, byId: Map<string, ResolvedComponent>, flows: ResolvedFlow[], issues: Issue[], path: string): ResolvedSlo {
  const base = { name, type: s.type, description: s.description, quantile: 0.99 };
  switch (s.type) {
    case "latency": {
      const from = needComponent(byId, s.from, "from");
      const to = needComponent(byId, s.to, "to");
      if (byId.get(from)!.type.kind !== "source") issues.push({ severity: "warning", path, message: `"from" should be a source (latency is measured from record creation)` });
      if (!reachable(from, to, flows)) throw new Error(`No flow path from "${from}" to "${to}"`);
      const q = PERCENTILES[(s.percentile ?? "p99").toLowerCase()];
      if (!q) throw new Error(`Unknown percentile "${s.percentile}" (use p50, p90, p95, p99, p99.9)`);
      return { ...base, from, to, quantile: q, threshold: parseDuration(s.threshold ?? s.max ?? "1s") };
    }
    case "freshness":
      return { ...base, target: needComponent(byId, s.target ?? s.to, "target"), threshold: parseDuration(s.max ?? s.threshold ?? "1h") };
    case "deadline": {
      const target = needComponent(byId, s.target, "target");
      if (byId.get(target)!.type.kind !== "batch") throw new Error(`Deadline SLOs apply to batch jobs ("${target}" is a ${byId.get(target)!.type.kind})`);
      return { ...base, target, threshold: parseTimeOfDay(s.by ?? "06:00") };
    }
    case "data_loss": {
      const raw = s.max ?? s.threshold ?? 0;
      const isRatio = typeof raw === "string" && raw.trim().endsWith("%");
      return { ...base, threshold: parseNumber(raw), ratio: isRatio };
    }
    case "cost":
      return { ...base, threshold: parseNumber(s.budget ?? s.max ?? s.threshold ?? 0) };
    case "availability":
      return { ...base, target: needComponent(byId, s.target, "target"), threshold: parseRatio(s.min ?? s.threshold ?? "99.9%") };
    case "query_latency": {
      const target = needComponent(byId, s.target, "target");
      const t = byId.get(target)!;
      if (!t.type.model.queries || !t.params[t.type.model.queries.poolParam]) throw new Error(`"${target}" does not send queries to a warehouse (needs a BI component with a warehouse)`);
      const q = PERCENTILES[(s.percentile ?? "p95").toLowerCase()];
      if (!q) throw new Error(`Unknown percentile "${s.percentile}"`);
      return { ...base, target, quantile: q, threshold: parseDuration(s.threshold ?? s.max ?? "5s") };
    }
  }
}

// ------------------------------------------------------------------ scenarios

function resolveTraffic(t: TrafficSpec | undefined, path: string, issues: Issue[]): ResolvedTraffic {
  const out: ResolvedTraffic = { multiplier: 1, spikes: [] };
  if (!t) return out;
  guard(issues, path, () => {
    out.profile = t.profile;
    out.multiplier = t.multiplier !== undefined ? parseNumber(t.multiplier) : 1;
    out.peakToAvg = t.peakToAvg;
    out.peakHour = t.peakHour;
    out.rampTo = t.rampTo;
    out.burstiness = t.burstiness !== undefined ? parseRatio(t.burstiness) : undefined;
    out.spikes = (t.spikes ?? []).map((s) => ({
      at: parseInstant(s.at),
      duration: parseDuration(s.duration),
      factor: s.factor,
      ramp: s.ramp !== undefined ? parseDuration(s.ramp) : 300,
    }));
    if (t.series) {
      out.series = t.series.map(([tm, v]) => [parseInstant(tm), v] as [number, number]).sort((a, b) => a[0] - b[0]);
      out.profile = out.profile ?? "replay";
    }
  });
  return out;
}

/** "20:30" → time of day on day 1; "2h", "90m", 3600 → offset from start. */
export function parseInstant(v: number | string): number {
  if (typeof v === "string" && /^\d{1,2}:\d{2}(:\d{2})?$/.test(v.trim())) return parseTimeOfDay(v);
  if (typeof v === "string" && /^d(\d+)\s+\d{1,2}:\d{2}$/.test(v.trim())) {
    const m = /^d(\d+)\s+(\d{1,2}:\d{2})$/.exec(v.trim())!;
    return (Number(m[1]) - 1) * 86400 + parseTimeOfDay(m[2]);
  }
  return parseDuration(v);
}

const INCIDENT_DEFAULTS: Record<string, { factor: number; fraction: number; keyShare: number; duration: number }> = {
  outage: { factor: 0, fraction: 0, keyShare: 0, duration: 600 },
  degradation: { factor: 0.5, fraction: 0, keyShare: 0, duration: 1800 },
  capacity_cut: { factor: 0.5, fraction: 0, keyShare: 0, duration: 3600 },
  az_outage: { factor: 0, fraction: 0, keyShare: 0, duration: 1800 },
  upstream_delay: { factor: 0, fraction: 0, keyShare: 0, duration: 7200 },
  poison_messages: { factor: 1, fraction: 0.001, keyShare: 0, duration: 1800 },
  schema_drift: { factor: 1, fraction: 0.05, keyShare: 0, duration: 3600 },
  rate_limit_cut: { factor: 0.5, fraction: 0, keyShare: 0, duration: 3600 },
  hot_key: { factor: 1, fraction: 0, keyShare: 0.25, duration: 3600 },
};

function resolveIncident(inc: IncidentSpec, byId: Map<string, ResolvedComponent>, path: string): ResolvedIncident {
  const d = INCIDENT_DEFAULTS[inc.type];
  if (inc.type === "az_outage") {
    if (!inc.az) throw new Error(`az_outage needs "az"`);
  } else if (!inc.target) {
    throw new Error(`${inc.type} needs a "target" component`);
  } else if (!byId.has(inc.target)) {
    throw new Error(`Unknown target "${inc.target}"`);
  }
  if (inc.type === "upstream_delay" || inc.type === "hot_key") {
    const t = byId.get(inc.target!);
    if (t && t.type.kind !== "source") throw new Error(`${inc.type} targets a source component (${path})`);
  }
  return {
    type: inc.type,
    target: inc.target,
    az: inc.az,
    at: parseInstant(inc.at),
    duration: inc.duration !== undefined ? parseDuration(inc.duration) : d.duration,
    factor: inc.factor !== undefined ? parseNumber(inc.factor) : d.factor,
    fraction: inc.fraction !== undefined ? parseRatio(inc.fraction) : d.fraction,
    keyShare: inc.keyShare !== undefined ? parseRatio(inc.keyShare) : d.keyShare,
    description: inc.description,
  };
}

function resolveScenarios(spec: ArchitectureSpec, settings: ResolvedSettings, byId: Map<string, ResolvedComponent>, issues: Issue[]): Map<string, ResolvedScenario> {
  const out = new Map<string, ResolvedScenario>();
  const entries: Array<[string, ScenarioSpec]> = Object.entries(spec.scenarios ?? {});
  if (!entries.some(([n]) => n === "baseline")) entries.unshift(["baseline", { description: "Typical day with each source's own traffic profile" }]);
  for (const [name, sc] of entries) {
    const path = `scenarios.${name}`;
    const r: ResolvedScenario = {
      name,
      description: sc.description,
      horizon: settings.horizon,
      tick: settings.tick,
      seed: sc.seed ?? settings.seed,
      traffic: resolveTraffic(sc.traffic, `${path}.traffic`, issues),
      sourceTraffic: {},
      incidents: [],
      growth: 0,
      months: sc.months ?? 24,
    };
    guard(issues, path, () => {
      if (sc.horizon !== undefined) r.horizon = Math.max(60, parseDuration(sc.horizon));
      if (sc.tick !== undefined && sc.tick !== "auto") r.tick = parseDuration(sc.tick);
      if (sc.growth !== undefined) r.growth = parseRatio(sc.growth);
    });
    for (const [src, t] of Object.entries(sc.sources ?? {})) {
      const c = byId.get(src);
      if (!c) issues.push({ severity: "error", path: `${path}.sources.${src}`, message: `Unknown component "${src}"` });
      else if (c.type.kind !== "source") issues.push({ severity: "error", path: `${path}.sources.${src}`, message: `"${src}" is not a source` });
      else r.sourceTraffic[src] = resolveTraffic(t, `${path}.sources.${src}`, issues);
    }
    (sc.incidents ?? []).forEach((inc, i) => {
      try {
        r.incidents.push(resolveIncident(inc, byId, `${path}.incidents[${i}]`));
      } catch (e) {
        issues.push({ severity: "error", path: `${path}.incidents[${i}]`, message: (e as Error).message });
      }
    });
    out.set(name, r);
  }
  return out;
}

export function getScenario(arch: ResolvedArchitecture, name?: string): ResolvedScenario {
  const key = name ?? "baseline";
  const s = arch.scenarios.get(key);
  if (!s) throw new Error(`Unknown scenario "${key}". Available: ${[...arch.scenarios.keys()].join(", ")}`);
  return s;
}

/** Returns a copy of the component type definition's param, or undefined. */
export function paramDef(type: ComponentType, key: string): ParamDef | undefined {
  return type.params.find((p) => p.key === key);
}
