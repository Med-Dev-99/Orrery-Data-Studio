import { bool, num, str } from "../catalog/common";
import { isEuRegion } from "../spec/resolve";
import type { DataClass, ResolvedArchitecture } from "../spec/types";
import { buildTopology } from "../engine/graph";
import { formatDuration } from "../units";

const RANK: Record<DataClass, number> = { public: 0, internal: 1, confidential: 2, pii: 3, sensitive: 4 };
const BY_RANK: DataClass[] = ["public", "internal", "confidential", "pii", "sensitive"];
const PSEUDONYMISED = "pseudonymised";

export interface LineageEntry {
  id: string;
  label: string;
  /** Highest classification of data present at this component. */
  classification: DataClass | typeof PSEUDONYMISED;
  /** Sources whose personal data reaches this component unmasked. */
  piiOrigins: string[];
  /** Sources whose personal data reaches it only after masking. */
  maskedOrigins: string[];
  residencies: string[];
  region: string;
  external: boolean;
  stores: boolean;
}

/** Propagates data classification along flows; masking components pseudonymise personal data. */
export function lineage(arch: ResolvedArchitecture): Map<string, LineageEntry> {
  const topo = buildTopology(arch);
  const out = new Map<string, LineageEntry>();
  for (const id of topo.order) {
    const c = arch.byId.get(id)!;
    let rank = c.type.kind === "source" ? RANK[c.data.classification] : 0;
    const pii = new Set<string>();
    const masked = new Set<string>();
    const residencies = new Set<string>();
    let pseudo = false;
    if (c.type.kind === "source") {
      if (rank >= RANK.pii) pii.add(id);
      if (c.data.residency) residencies.add(c.data.residency);
    }
    for (const f of topo.inFlows.get(id) ?? []) {
      const up = out.get(f.from);
      if (!up) continue;
      up.piiOrigins.forEach((o) => pii.add(o));
      up.maskedOrigins.forEach((o) => masked.add(o));
      up.residencies.forEach((r) => residencies.add(r));
      if (up.classification === PSEUDONYMISED) pseudo = true;
      else rank = Math.max(rank, RANK[up.classification]);
    }
    if (c.type.masksPii && pii.size > 0) {
      pii.forEach((o) => masked.add(o));
      pii.clear();
      pseudo = true;
      rank = Math.min(rank, RANK.confidential);
    }
    const classification: LineageEntry["classification"] = pii.size > 0 ? BY_RANK[Math.max(rank, RANK.pii)] : pseudo && rank <= RANK.confidential ? PSEUDONYMISED : BY_RANK[rank];
    out.set(id, {
      id,
      label: c.label,
      classification,
      piiOrigins: [...pii],
      maskedOrigins: [...masked],
      residencies: [...residencies],
      region: c.type.external && typeof c.params.providerRegion === "string" ? str(c.params, "providerRegion") : c.region,
      external: !!c.type.external,
      stores: c.type.kind === "log" || c.type.family === "storage",
    });
  }
  return out;
}

export interface ResidencyViolation {
  component: string;
  origin: string;
  residency: string;
  region: string;
}

export function residencyViolations(arch: ResolvedArchitecture, lin = lineage(arch)): ResidencyViolation[] {
  const out: ResidencyViolation[] = [];
  for (const e of lin.values()) {
    for (const origin of e.piiOrigins) {
      const src = arch.byId.get(origin)!;
      const res = src.data.residency;
      if (!res) continue;
      const ok = res.toLowerCase() === "eu" ? isEuRegion(e.region) : e.region.toLowerCase().startsWith(res.toLowerCase());
      if (!ok) out.push({ component: e.id, origin, residency: res, region: e.region });
    }
  }
  return out;
}

export interface ErasureStep {
  component: string;
  method: string;
  /** Seconds until personal data is physically gone after a request. */
  timeToErase: number;
  note: string;
}

export interface DsarPlan {
  origin: string;
  steps: ErasureStep[];
  worstCase: number;
  compliant: boolean;
  summary: string;
}

/** GDPR Art. 17 erasure: where a data subject's records live and how long each store takes to forget them. */
export function dsarPlan(arch: ResolvedArchitecture, lin = lineage(arch)): DsarPlan[] {
  const plans: DsarPlan[] = [];
  const sources = arch.components.filter((c) => c.type.kind === "source" && RANK[c.data.classification] >= RANK.pii);
  for (const src of sources) {
    const steps: ErasureStep[] = [];
    for (const e of lin.values()) {
      if (!e.piiOrigins.includes(src.id) || e.id === src.id) continue;
      const c = arch.byId.get(e.id)!;
      if (c.type.kind === "log") {
        const lm = c.type.model.log!;
        const retention = lm.retention(c.params);
        if (lm.erasure === "retention-only") {
          steps.push({ component: c.id, method: "wait for retention to expire", timeToErase: retention, note: `immutable log: records disappear after ${formatDuration(retention)}` });
        } else if (lm.erasure === "row-delete") {
          const snap = num(c.params, "snapshotRetention", 7 * 86400);
          const compaction = bool(c.params, "compaction") ? 3600 : 86400;
          steps.push({
            component: c.id,
            method: "row-level DELETE, then compaction + snapshot expiry",
            timeToErase: compaction + snap,
            note: `logically deleted at once; physically gone after snapshot expiry (${formatDuration(snap)})`,
          });
        } else {
          steps.push({ component: c.id, method: "rewrite affected files", timeToErase: 86400, note: "immutable objects: a batch job must rewrite files containing the subject" });
        }
      } else if (c.type.stateful && c.type.family === "storage") {
        steps.push({ component: c.id, method: "DELETE by subject key", timeToErase: 3600, note: "transactional store; mind backups" });
      } else if (c.type.external) {
        steps.push({ component: c.id, method: "processor deletion request", timeToErase: 30 * 86400, note: `external processor${bool(c.params, "dpa") ? " under a DPA" : " WITHOUT a DPA"}` });
      }
    }
    const worstCase = steps.reduce((m, s) => Math.max(m, s.timeToErase), 0);
    const limit = 30 * 86400;
    plans.push({
      origin: src.id,
      steps,
      worstCase,
      compliant: worstCase <= limit,
      summary: steps.length
        ? `${steps.length} store(s) hold personal data from ${src.id}; worst-case erasure ${formatDuration(worstCase)} (GDPR: without undue delay, at most ~1 month)`
        : `no downstream store holds unmasked personal data from ${src.id}`,
    });
  }
  return plans;
}

/** GDPR Art. 30 record of processing, as Markdown. */
export function article30Register(arch: ResolvedArchitecture, lin = lineage(arch)): string {
  const rows: string[] = [];
  for (const e of lin.values()) {
    if (e.piiOrigins.length === 0 && e.maskedOrigins.length === 0) continue;
    const c = arch.byId.get(e.id)!;
    const retention = c.type.model.log ? c.type.model.log.retention(c.params) : undefined;
    rows.push(
      `| ${c.label} | ${c.preset?.title ?? c.type.title} | ${e.classification} | ${[...e.piiOrigins, ...e.maskedOrigins.map((o) => `${o} (masked)`)].join(", ")} | ${e.region}${e.external ? " (external)" : ""} | ${retention === undefined ? "n/a" : Number.isFinite(retention) ? formatDuration(retention) : "unlimited"} |`,
    );
  }
  return [
    `# Record of processing activities: ${arch.name}`,
    "",
    "Generated by Preflight from the architecture spec. Complete purposes, legal bases and recipients before filing.",
    "",
    "| System | Kind | Data class | Personal data from | Location | Retention |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
