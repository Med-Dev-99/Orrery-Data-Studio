import { FAMILY_LABELS, num, str, type Family } from "../catalog";
import { priceOf, SECONDS_PER_MONTH } from "../catalog/prices";
import type { ResolvedArchitecture, ResolvedComponent } from "../spec/types";
import { buildTopology } from "../engine/graph";
import { residentResources, residentsByHost } from "../hosting/model";
import { formatMoney, formatPct } from "../units";
import { analyze, type AnalyticResult } from "./analytic";

/**
 * Cost allocation (showback / chargeback) and unit economics. Every component's monthly cost is pushed down the data
 * flow to the data products that consume it, in proportion to the records each flow carries; shared resources are
 * first split among their users (a server among its residents by footprint, a warehouse among the jobs and
 * dashboards by bytes scanned, an orchestrator among its jobs, a backup to the store it protects). Platform tooling
 * (monitoring, catalogs, deploy platforms) is spread as overhead in proportion to the rest.
 */

export interface ProductCost {
  id: string;
  label: string;
  owner: string;
  /** Monthly cost allocated to this data product (including its own cost). */
  cost: number;
  /** Records delivered to it per month. */
  recordsPerMonth: number;
  /** Cost per million records delivered. */
  perMillion?: number;
  share: number;
  /** Largest contributors to its cost. */
  contributors: Array<{ component: string; label: string; cost: number }>;
}

export interface TeamCost {
  team: string;
  /** Producer pays: cost of the components the team owns (after shared resources are split). */
  owns: number;
  /** Consumer pays: cost allocated to the data products the team owns. */
  consumes: number;
  components: string[];
  products: string[];
}

export interface CostAllocation {
  currency: string;
  total: number;
  labour: number;
  infrastructure: number;
  /** Platform tooling spread over everything (monitoring, catalogs, deploy platforms). */
  overhead: number;
  products: ProductCost[];
  teams: TeamCost[];
  byFamily: Array<{ family: string; label: string; cost: number; share: number }>;
  /** Monthly cost per component after shared resources were split (what each component "really" costs). */
  effective: Array<{ id: string; label: string; family: string; direct: number; effective: number; labour: number }>;
  units: Array<{ name: string; value: number; per: string }>;
  /** Component → data product money flows (for Sankey diagrams). */
  links: Array<{ from: string; to: string; cost: number }>;
  summary: string;
}

const OVERHEAD_FAMILIES = new Set<Family>(["ops", "governance"]);

export function ownerOf(arch: ResolvedArchitecture, c: ResolvedComponent): string {
  return c.tags.team ?? c.tags.owner ?? arch.spec.owner ?? "unassigned";
}

export function costAllocation(arch: ResolvedArchitecture, opts: { scenario?: string; avg?: AnalyticResult } = {}): CostAllocation {
  const avg = opts.avg ?? analyze(arch, { scenario: opts.scenario, load: "avg" });
  const topo = buildTopology(arch);
  const fx = arch.settings.fx;
  const direct = new Map<string, number>();
  const labourOf = new Map<string, number>();
  for (const c of arch.components) {
    const cost = avg.costByComponent[c.id] ?? 0;
    direct.set(c.id, cost);
    labourOf.set(c.id, Math.min(cost, num(c.params, "opsHours", 0) * priceOf("labour.hour", c.prices) * fx * num(c.params, "costFactor", 1)));
  }
  const eff = new Map(direct);
  const move = (from: string, weights: Array<[string, number]>) => {
    const total = weights.reduce((s, [, w]) => s + w, 0);
    const amount = eff.get(from) ?? 0;
    if (!(total > 0) || amount === 0) return false;
    for (const [to, w] of weights) eff.set(to, (eff.get(to) ?? 0) + (amount * w) / total);
    eff.set(from, 0);
    return true;
  };

  // 1. Backups belong to what they protect.
  for (const c of arch.components) {
    if (c.typeId !== "ops.backup") continue;
    const of = str(c.params, "of", "");
    if (of && arch.byId.has(of)) move(c.id, [[of, 1]]);
  }
  // 2. Servers split among residents by footprint (CPU and memory equally weighted).
  for (const [host, residents] of residentsByHost(arch)) {
    if (!residents.length) continue;
    const res = residents.map((r) => [r, residentResources(r)] as const);
    const cpu = res.reduce((s, [, x]) => s + x.cpu, 0) || 1;
    const mem = res.reduce((s, [, x]) => s + x.memGb, 0) || 1;
    move(host, res.map(([r, x]) => [r.id, x.cpu / cpu + x.memGb / mem]));
  }
  // 3. Warehouses split among batch jobs and dashboards by bytes scanned per month; orchestrators by runs.
  for (const c of arch.components) {
    const m = c.type.model;
    if (m.warehouse) {
      const w: Array<[string, number]> = [];
      for (const b of avg.batch) if (b.pool === c.id) w.push([b.id, b.scannedBytes * (SECONDS_PER_MONTH / Math.max(60, b.period))]);
      for (const x of arch.components) {
        const q = x.type.model.queries;
        if (q && str(x.params, q.poolParam, "") === c.id) w.push([x.id, q.queriesPerSec(x.params) * SECONDS_PER_MONTH * q.scanBytes(x.params)]);
      }
      move(c.id, w);
    } else if (m.orchestrator) {
      const w: Array<[string, number]> = [];
      for (const b of avg.batch) if (str(arch.byId.get(b.id)!.params, "orchestrator", "") === c.id) w.push([b.id, SECONDS_PER_MONTH / Math.max(60, b.period)]);
      move(c.id, w);
    }
  }
  // 4. Platform tooling becomes overhead.
  let overhead = 0;
  for (const c of arch.components) {
    const v = eff.get(c.id) ?? 0;
    if (v === 0) continue;
    const overheadLike = OVERHEAD_FAMILIES.has(c.type.family) && c.type.kind === "pool";
    const isolated = c.type.kind === "pool" || ((topo.inFlows.get(c.id) ?? []).length === 0 && (topo.outFlows.get(c.id) ?? []).length === 0 && !c.type.model.queries);
    if (overheadLike || isolated) {
      overhead += v;
      eff.set(c.id, 0);
    }
  }

  // 5. Push data-path costs down the flows to data products (terminals and dashboards).
  const isProduct = (c: ResolvedComponent) => {
    if (c.type.kind === "pool" || c.type.kind === "source") return false;
    if (c.type.model.queries) return true;
    return (topo.outFlows.get(c.id) ?? []).length === 0 && (topo.inFlows.get(c.id) ?? []).length > 0;
  };
  const products = arch.components.filter(isProduct);
  const productIds = new Set(products.map((p) => p.id));
  const shares = new Map<string, Map<string, number>>();
  for (let i = topo.order.length - 1; i >= 0; i--) {
    const id = topo.order[i];
    const m = new Map<string, number>();
    if (productIds.has(id)) m.set(id, 1);
    const outs = topo.outFlows.get(id) ?? [];
    if (!productIds.has(id) && outs.length) {
      const ws = outs.map((f) => avg.rates.edges.get(f.id)?.records ?? 0);
      const total = ws.reduce((s, w) => s + w, 0);
      outs.forEach((f, k) => {
        const w = total > 0 ? ws[k] / total : 1 / outs.length;
        for (const [p, v] of shares.get(f.to) ?? []) m.set(p, (m.get(p) ?? 0) + v * w);
      });
    }
    shares.set(id, m);
  }
  const allocated = new Map<string, number>();
  const contrib = new Map<string, Map<string, number>>();
  const links: CostAllocation["links"] = [];
  let unallocated = 0;
  for (const c of arch.components) {
    const v = eff.get(c.id) ?? 0;
    if (v === 0) continue;
    const m = shares.get(c.id);
    if (!m || m.size === 0) {
      unallocated += v;
      continue;
    }
    for (const [p, s] of m) {
      const amt = v * s;
      allocated.set(p, (allocated.get(p) ?? 0) + amt);
      const cm = contrib.get(p) ?? new Map<string, number>();
      cm.set(c.id, (cm.get(c.id) ?? 0) + amt);
      contrib.set(p, cm);
      if (amt > 0) links.push({ from: c.id, to: p, cost: amt });
    }
  }
  overhead += unallocated;
  // Overhead spread over products in proportion to what they already carry.
  const carried = [...allocated.values()].reduce((s, v) => s + v, 0);
  const total = [...direct.values()].reduce((s, v) => s + v, 0);
  const productRows: ProductCost[] = products.map((p) => {
    const own = allocated.get(p.id) ?? 0;
    const cost = own + (carried > 0 ? (overhead * own) / carried : products.length ? overhead / products.length : 0);
    const records = (avg.rates.inRecords.get(p.id) ?? 0) * SECONDS_PER_MONTH;
    const cm = [...(contrib.get(p.id) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1]);
    return {
      id: p.id,
      label: p.label,
      owner: ownerOf(arch, p),
      cost,
      recordsPerMonth: records,
      perMillion: records > 0 ? (cost / records) * 1e6 : undefined,
      share: total > 0 ? cost / total : 0,
      contributors: cm.slice(0, 5).map(([id, v]) => ({ component: id, label: arch.byId.get(id)!.label, cost: v })),
    };
  });
  productRows.sort((a, b) => b.cost - a.cost);

  const teams = new Map<string, TeamCost>();
  const team = (t: string) => {
    if (!teams.has(t)) teams.set(t, { team: t, owns: 0, consumes: 0, components: [], products: [] });
    return teams.get(t)!;
  };
  for (const c of arch.components) {
    const t = team(ownerOf(arch, c));
    t.components.push(c.id);
    t.owns += direct.get(c.id) ?? 0;
  }
  for (const p of productRows) {
    const t = team(p.owner);
    t.consumes += p.cost;
    t.products.push(p.id);
  }

  const fam = new Map<string, number>();
  for (const c of arch.components) fam.set(c.type.family, (fam.get(c.type.family) ?? 0) + (direct.get(c.id) ?? 0));
  const byFamily = [...fam.entries()]
    .filter(([, v]) => v > 0)
    .map(([family, cost]) => ({ family, label: FAMILY_LABELS[family as Family] ?? family, cost, share: total > 0 ? cost / total : 0 }))
    .sort((a, b) => b.cost - a.cost);

  const labour = [...labourOf.values()].reduce((s, v) => s + v, 0);
  let produced = 0;
  let producedBytes = 0;
  for (const c of arch.components) {
    if (c.type.kind !== "source") continue;
    produced += (avg.rates.outRecords.get(c.id) ?? 0) * SECONDS_PER_MONTH;
    producedBytes += (avg.rates.outBytes.get(c.id) ?? 0) * SECONDS_PER_MONTH;
  }
  const units: CostAllocation["units"] = [];
  if (produced > 0) units.push({ name: "per million records ingested", value: (total / produced) * 1e6, per: "1M records" });
  if (producedBytes > 0) units.push({ name: "per GB ingested", value: (total / producedBytes) * 1e9, per: "GB" });
  for (const [k, v] of Object.entries(arch.settings.units)) units.push({ name: `per ${k.replace(/s$/, "")}`, value: total / v, per: k.replace(/s$/, "") });

  const cur = arch.settings.currency;
  const top = productRows[0];
  const summary = [
    `${formatMoney(total, cur)}/month${labour > 0 ? ` (${formatPct(labour / Math.max(1e-9, total))} ops labour)` : ""} across ${productRows.length} data products.`,
    top ? `${top.label} carries ${formatPct(top.share)} (${formatMoney(top.cost, cur)}${top.perMillion !== undefined ? `, ${formatMoney(top.perMillion, cur)} per million records delivered` : ""}).` : "",
    units[0] ? `${formatMoney(units[0].value, cur)} ${units[0].name}.` : "",
    overhead > 0 ? `${formatMoney(overhead, cur)} of shared platform cost spread as overhead.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    currency: cur,
    total,
    labour,
    infrastructure: total - labour,
    overhead,
    products: productRows,
    teams: [...teams.values()].sort((a, b) => b.consumes + b.owns - (a.consumes + a.owns)),
    byFamily,
    effective: arch.components
      .map((c) => ({ id: c.id, label: c.label, family: c.type.family, direct: direct.get(c.id) ?? 0, effective: eff.get(c.id) ?? 0, labour: labourOf.get(c.id) ?? 0 }))
      .filter((x) => x.direct > 0 || x.effective > 0)
      .sort((a, b) => b.direct - a.direct),
    units,
    links: links.sort((a, b) => b.cost - a.cost),
    summary,
  };
}
