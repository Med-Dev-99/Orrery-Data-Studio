import type { ResolvedArchitecture } from "../spec/types";
import { monteCarlo } from "../engine/montecarlo";
import { formatMoney, formatPct } from "../units";
import { analyze } from "./analytic";
import { review, type Finding } from "./review";

export interface CompareEntry {
  name: string;
  monthlyCost: number;
  costRange?: [number, number];
  maxRho: number;
  bottleneck?: string;
  slosPassed: number;
  slosTotal: number;
  /** Monte Carlo probability that every SLO holds (when runs > 0). */
  allSlosProbability?: number;
  score: number;
  criticalFindings: number;
}

export interface CompareResult {
  scenario: string;
  entries: CompareEntry[];
  pareto: string[];
  recommended?: string;
  rationale: string;
}

/** Ranks alternative designs on cost vs risk and returns the Pareto front. */
export function compareArchitectures(archs: ResolvedArchitecture[], opts: { scenario?: string; runs?: number } = {}): CompareResult {
  const scenario = opts.scenario ?? "baseline";
  const entries: CompareEntry[] = archs.map((a) => {
    const avg = analyze(a, { scenario, load: "avg" });
    const peak = analyze(a, { scenario, load: "peak" });
    const rv = review(a, { scenario });
    const e: CompareEntry = {
      name: a.name,
      monthlyCost: avg.monthlyCost,
      maxRho: peak.maxRho,
      bottleneck: peak.bottleneck?.id,
      slosPassed: peak.slos.filter((s) => s.pass).length,
      slosTotal: peak.slos.length,
      score: rv.score,
      criticalFindings: rv.findings.filter((f: Finding) => f.severity === "critical").length,
    };
    if (opts.runs && opts.runs > 0) {
      const mc = monteCarlo(a, { scenario, runs: opts.runs });
      e.monthlyCost = mc.monthlyCost.p50;
      e.costRange = [mc.monthlyCost.p10, mc.monthlyCost.p90];
      const runsOk = mc.slos.length ? Math.min(...mc.slos.map((s) => s.passRate)) : 1;
      e.allSlosProbability = runsOk;
    }
    return e;
  });
  const risk = (e: CompareEntry) => (e.allSlosProbability !== undefined ? 1 - e.allSlosProbability : e.slosTotal ? 1 - e.slosPassed / e.slosTotal : Math.max(0, e.maxRho - 0.5));
  const pareto = entries
    .filter((e) => !entries.some((o) => o !== e && o.monthlyCost <= e.monthlyCost && risk(o) <= risk(e) && (o.monthlyCost < e.monthlyCost || risk(o) < risk(e))))
    .map((e) => e.name);
  const viable = entries.filter((e) => risk(e) <= 0.05 && e.maxRho < 1 && e.criticalFindings === 0);
  const pick = (viable.length ? viable : entries).slice().sort((a, b) => risk(a) - risk(b) || a.monthlyCost - b.monthlyCost)[0];
  const cheapestViable = viable.slice().sort((a, b) => a.monthlyCost - b.monthlyCost)[0];
  const recommended = cheapestViable ?? pick;
  const rationale = recommended
    ? `${recommended.name}: ${formatMoney(recommended.monthlyCost, archs[0]?.settings.currency)}/month, peak utilisation ${formatPct(recommended.maxRho)}${recommended.allSlosProbability !== undefined ? `, all SLOs met in ${formatPct(recommended.allSlosProbability)} of simulated days` : `, ${recommended.slosPassed}/${recommended.slosTotal} SLOs at peak`}${viable.length ? " — cheapest design that meets every SLO without critical findings." : " — no design meets every SLO; this one is the least risky."}`
    : "nothing to compare";
  return { scenario, entries, pareto, recommended: recommended?.name, rationale };
}
