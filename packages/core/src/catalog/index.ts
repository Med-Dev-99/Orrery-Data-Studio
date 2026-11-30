import { batchTypes } from "./defs/batch";
import { computeTypes } from "./defs/compute";
import { databaseTypes } from "./defs/databases";
import { ingestTypes } from "./defs/ingest";
import { servingTypes } from "./defs/serving";
import { sourceTypes } from "./defs/sources";
import { storageTypes } from "./defs/storage";
import { streamTypes } from "./defs/streams";
import { warehouseTypes } from "./defs/warehouses";
import { hostingTypes } from "./defs/hosting";
import { BASE_PROFILES, PRESET_PROFILES, selfHostProfile } from "./selfhost";
import { BASE_CATEGORY, CATEGORIES, PRESETS, type CategoryId, type Preset } from "./presets";
import { PRICE_BOOK } from "./prices";
import type { ComponentType, Family, SelfHostProfile } from "./types";

export * from "./types";
export * from "./prices";
export * from "./presets";
export { usl, num, str, bool } from "./common";
export { smallFileAmplification } from "./defs/storage";
export { hostSpec, backupRunBytes, backupStoredBytes, OPS_ROLES, type OpsRole } from "./defs/hosting";
export * from "./hostplans";
export * from "./delivery";
export { isHosted } from "./common";

const ALL: ComponentType[] = [
  ...sourceTypes,
  ...ingestTypes,
  ...streamTypes,
  ...computeTypes,
  ...batchTypes,
  ...storageTypes,
  ...databaseTypes,
  ...warehouseTypes,
  ...servingTypes,
  ...hostingTypes,
];

const BY_TYPE = new Map<string, ComponentType>();
for (const t of ALL) {
  if (BY_TYPE.has(t.type)) throw new Error(`Duplicate component type ${t.type}`);
  BY_TYPE.set(t.type, t);
}

const BY_PRESET = new Map<string, Preset>();
for (const p of PRESETS) {
  if (BY_PRESET.has(p.id) || BY_TYPE.has(p.id)) throw new Error(`Duplicate preset id ${p.id}`);
  const base = BY_TYPE.get(p.type);
  if (!base) throw new Error(`Preset ${p.id} refers to unknown type ${p.type}`);
  for (const [from, to] of Object.entries(p.prices ?? {})) {
    if (!PRICE_BOOK.has(from) || !PRICE_BOOK.has(to)) throw new Error(`Preset ${p.id} remaps unknown price key ${from} -> ${to}`);
  }
  BY_PRESET.set(p.id, p);
}
for (const t of ALL) if (!BASE_CATEGORY[t.type]) throw new Error(`Base type ${t.type} has no palette category`);
for (const t of ALL) if (BASE_PROFILES[t.type]) t.selfHost = BASE_PROFILES[t.type];
for (const id of Object.keys(BASE_PROFILES)) if (!BY_TYPE.has(id)) throw new Error(`Self-host profile for unknown type ${id}`);
for (const id of Object.keys(PRESET_PROFILES)) if (!BY_PRESET.has(id)) throw new Error(`Self-host profile for unknown preset ${id}`);

/** How a type reference runs on a server you manage; undefined for managed-only products. */
export function profileOf(typeRef: string): SelfHostProfile | undefined {
  const r = resolveTypeRef(typeRef);
  if (!r) return undefined;
  return selfHostProfile(r.type.type, r.preset?.id, r.preset?.cloud, r.type.selfHost);
}

export const FAMILY_ORDER: Family[] = ["source", "ingest", "stream", "compute", "batch", "storage", "warehouse", "orchestrator", "serving", "governance", "network", "hosting", "ops"];

export const FAMILY_LABELS: Record<Family, string> = {
  source: "Sources",
  ingest: "Ingestion",
  stream: "Streams & queues",
  compute: "Stream & service compute",
  batch: "Batch jobs",
  storage: "Storage",
  warehouse: "Warehouses",
  orchestrator: "Orchestration",
  serving: "Serving & consumers",
  governance: "Governance",
  hosting: "Servers & platforms",
  network: "Networking",
  ops: "Operations",
};

export function listComponentTypes(): ComponentType[] {
  return [...ALL].sort((a, b) => FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family));
}

export function getComponentType(type: string): ComponentType | undefined {
  return BY_TYPE.get(type);
}

export function listPresets(): Preset[] {
  return [...PRESETS];
}

export function getPreset(id: string): Preset | undefined {
  return BY_PRESET.get(id);
}

/** Resolves a spec `type`: a base type id ("stream.kafka") or a product preset id ("aws.msk"). */
export function resolveTypeRef(ref: string): { type: ComponentType; preset?: Preset } | undefined {
  const base = BY_TYPE.get(ref);
  if (base) return { type: base };
  const preset = BY_PRESET.get(ref);
  if (!preset) return undefined;
  return { type: BY_TYPE.get(preset.type)!, preset };
}

/** Palette category of a type reference (preset or base type). */
export function categoryOf(ref: string): CategoryId | undefined {
  return BY_PRESET.get(ref)?.category ?? BASE_CATEGORY[ref];
}

export function categoryLabel(id: CategoryId): string {
  return CATEGORIES.find((c) => c.id === id)?.label ?? id;
}

/** Levenshtein-based suggestion for unknown type names (base types, preset ids and product names). */
export function suggestComponentType(type: string): string | undefined {
  let best: string | undefined;
  let bestScore = Infinity;
  const needle = type.toLowerCase();
  const consider = (id: string, alt: string[]) => {
    let score = levenshtein(needle, id);
    for (const a of alt) score = Math.min(score, levenshtein(needle, a) + 1);
    if (id.includes(needle) || alt.some((a) => a === needle)) score = 0;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  };
  for (const t of BY_TYPE.keys()) consider(t, [t.split(".")[1] ?? t]);
  for (const p of PRESETS) consider(p.id, [p.title.toLowerCase(), p.id.split(".").pop() ?? p.id]);
  return bestScore <= Math.max(3, needle.length / 2) ? best : undefined;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[n];
}

/** Compact catalog summary for AI agents and docs. */
export function catalogSummary(): Array<{
  type: string;
  family: Family;
  kind: string;
  title: string;
  examples: string[];
  description: string;
  ports: string[];
  params: Array<{ key: string; kind: string; default?: unknown; description: string; options?: string[]; tunable?: boolean }>;
}> {
  return listComponentTypes().map((t) => ({
    type: t.type,
    family: t.family,
    kind: t.kind,
    title: t.title,
    examples: t.examples,
    description: t.description,
    ports: ["out", ...t.ports],
    params: t.params
      .filter((p) => !p.advanced)
      .map((p) => ({ key: p.key, kind: p.kind, default: p.default, description: p.description, options: p.options, tunable: p.tunable ? true : undefined })),
  }));
}

/** Compact product list for AI agents and docs: id, title, behaviour model and category. */
export function presetSummary(): Array<{ id: string; title: string; type: string; category: string; cloud: string; pricing?: string }> {
  return PRESETS.map((p) => ({ id: p.id, title: p.title, type: p.type, category: p.category, cloud: p.cloud, pricing: p.pricing }));
}
