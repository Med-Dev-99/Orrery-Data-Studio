#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import {
  analyze,
  analyzeHosting,
  formatHosting,
  guarantees,
  formatGuarantees,
  loadLadder,
  formatLadder,
  sloBudget,
  formatSloBudget,
  costAllocation,
  formatCostAllocation,
  planBackfill,
  formatBackfill,
  cloudExit,
  formatExit,
  planMigration,
  formatMigration,
  resolveArchitecture,
  EXIT_PROVIDERS,
  type ExitProvider,
  applyPatches,
  architectureJsonSchema,
  article30Register,
  backtest,
  blastRadius,
  calibrateCostFromFocus,
  calibrateFromObservation,
  catalogSummary,
  compareArchitectures,
  diffArchitectures,
  dsarPlan,
  FAMILY_LABELS,
  fitUsl,
  formatAnalytic,
  formatBlast,
  formatCompare,
  formatDuration,
  formatMonteCarlo,
  formatOptimize,
  formatReview,
  formatRunway,
  formatSensitivity,
  formatSimulation,
  getComponentType,
  getPreset,
  listPresets,
  CATEGORIES,
  CLOUD_LABELS,
  lineage,
  listComponentTypes,
  listPrices,
  monteCarlo,
  optimize,
  parseArchitectureYaml,
  parseCsv,
  parseDuration,
  parseRate,
  parseRatio,
  review,
  runway,
  sensitivity,
  simulate,
  stringifyArchitecture,
  uslPatches,
  type ArchitectureSpec,
  type ResolvedArchitecture,
} from "@preflight/core";
import { generate, TARGET_DESCRIPTIONS, TARGETS, type Target } from "@preflight/codegen";
import { detectFormat, importDbt, importOpenLineage, importTerraformState, parseOpenLineage } from "@preflight/importers";
import { c, error, info, print, printJson, progress } from "./term";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "../../..");

type Opts = Record<string, string | boolean | string[] | undefined>;

interface Command {
  summary: string;
  usage: string;
  options?: ParseArgsConfig["options"];
  run(pos: string[], o: Opts): Promise<number> | number;
}

class CliError extends Error {}

function load(path: string | undefined): { arch: ResolvedArchitecture; spec: ArchitectureSpec; path: string } {
  if (!path) throw new CliError("missing <spec.yaml>");
  if (!existsSync(path)) throw new CliError(`file not found: ${path}`);
  const r = parseArchitectureYaml(readFileSync(path, "utf8"));
  const errors = r.issues.filter((i) => i.severity === "error");
  for (const i of r.issues.filter((x) => x.severity === "warning")) info(`warning ${i.path}: ${i.message}`);
  if (!r.arch || !r.spec || errors.length) {
    for (const e of errors) error(`${c.bold(e.path)}: ${e.message}`);
    throw new CliError(`${path} is invalid (${errors.length} error${errors.length === 1 ? "" : "s"})`);
  }
  return { arch: r.arch, spec: r.spec, path };
}

const str = (o: Opts, k: string) => (typeof o[k] === "string" ? (o[k] as string) : undefined);
const int = (o: Opts, k: string, d: number) => (typeof o[k] === "string" ? Math.max(0, Math.round(Number(o[k]))) : d);
const scenarioOpt = { scenario: { type: "string", short: "s" }, json: { type: "boolean" }, md: { type: "boolean" } } as const;

function emit(o: Opts, md: string, json: unknown) {
  if (o.json) printJson(json);
  else if (o.md) process.stdout.write(md + "\n");
  else print(md);
}

function writeFile(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const COMMANDS: Record<string, Command> = {
  init: {
    summary: "Create a starter spec from an example",
    usage: "preflight init [name] [--from realtime-fraud|batch-elt|iot-telemetry|cdc-lakehouse|llm-enrichment]",
    options: { from: { type: "string" } },
    run(pos, o) {
      const from = str(o, "from") ?? "realtime-fraud";
      const src = join(REPO_ROOT, "examples", `${from}.yaml`);
      if (!existsSync(src)) throw new CliError(`unknown example "${from}"`);
      const name = pos[0] ?? "architecture";
      const target = `${name}.yaml`;
      if (existsSync(target)) throw new CliError(`${target} already exists`);
      writeFileSync(target, readFileSync(src, "utf8").replace(/^name: .*$/m, `name: ${name}`));
      print(`Created **${target}** from \`${from}\`. Next: \`preflight review ${target}\` and \`preflight simulate ${target} --runs 20\`.`);
      return 0;
    },
  },
  validate: {
    summary: "Validate a spec (errors, warnings, summary)",
    usage: "preflight validate <spec.yaml> [--json]",
    options: { json: { type: "boolean" } },
    run(pos, o) {
      const path = pos[0];
      if (!path || !existsSync(path)) throw new CliError(`file not found: ${path ?? "<spec.yaml>"}`);
      const r = parseArchitectureYaml(readFileSync(path, "utf8"));
      if (o.json) {
        printJson({ valid: !!r.arch, issues: r.issues });
        return r.arch ? 0 : 1;
      }
      for (const i of r.issues) (i.severity === "error" ? error : info)(`${i.severity} ${i.path}: ${i.message}`);
      if (!r.arch) return 1;
      print(`✅ **${r.arch.name}**: ${r.arch.components.length} components, ${r.arch.flows.length} flows, ${r.arch.slos.length} SLOs, scenarios: ${[...r.arch.scenarios.keys()].join(", ")}`);
      return 0;
    },
  },
  analyze: {
    summary: "Instant steady-state analysis (utilisation, latency, cost)",
    usage: "preflight analyze <spec.yaml> [--scenario s] [--load peak|avg] [--json]",
    options: { ...scenarioOpt, load: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const a = analyze(arch, { scenario: str(o, "scenario"), load: (str(o, "load") as "peak" | "avg") ?? "peak" });
      emit(o, formatAnalytic(a), { ...a, byId: undefined, rates: undefined });
      return 0;
    },
  },
  simulate: {
    summary: "Simulate a scenario (one run, or Monte Carlo with --runs)",
    usage: "preflight simulate <spec.yaml> [--scenario s] [--runs N] [--seed n] [--json] [--out result.json]",
    options: { ...scenarioOpt, runs: { type: "string", short: "n" }, seed: { type: "string" }, out: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const scenario = str(o, "scenario") ?? "baseline";
      const runs = int(o, "runs", 1);
      const seed = str(o, "seed") ? Number(str(o, "seed")) : undefined;
      if (runs > 1) {
        const mc = monteCarlo(arch, { scenario, runs, seed, onProgress: (d, t) => progress(d, t, "simulating") });
        const md = `${formatMonteCarlo(mc)}\n\n${formatSimulation(mc.representative)}`;
        if (str(o, "out")) writeFile(str(o, "out")!, JSON.stringify(mc, null, 2));
        emit(o, md, mc);
        return mc.slos.every((s) => s.passRate >= 0.95) ? 0 : 2;
      }
      const r = simulate(arch, { scenario, seed });
      if (str(o, "out")) writeFile(str(o, "out")!, JSON.stringify(r, null, 2));
      emit(o, formatSimulation(r), r);
      return r.slos.every((s) => s.pass) ? 0 : 2;
    },
  },
  hosting: {
    summary: "Self-hosting report: what runs on which server, fit, traffic, backups (RPO/RTO), exposure, TCO",
    usage: "preflight hosting <spec.yaml> [--scenario s] [--json]",
    options: { ...scenarioOpt },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const h = analyzeHosting(arch, { scenario: str(o, "scenario") });
      emit(o, formatHosting(h, arch.settings.currency, arch.settings.fx), h);
      return h.servers.every((s) => s.fits) ? 0 : 2;
    },
  },
  review: {
    summary: "Design review with evidence and auto-fixes",
    usage: "preflight review <spec.yaml> [--fix] [--write out.yaml] [--json]",
    options: { ...scenarioOpt, fix: { type: "boolean" }, write: { type: "string" } },
    run(pos, o) {
      const { arch, spec, path } = load(pos[0]);
      const r = review(arch, { scenario: str(o, "scenario") });
      emit(o, formatReview(r), r.findings);
      if (o.fix) {
        const patches = r.findings.flatMap((f) => (f.fix ? f.fix.patches : []));
        let fixed = spec;
        const applied: string[] = [];
        for (const f of r.findings) {
          if (!f.fix) continue;
          try {
            fixed = applyPatches(fixed, f.fix.patches);
            applied.push(f.fix.description);
          } catch (e) {
            info(`skipped fix for ${f.id}: ${(e as Error).message}`);
          }
        }
        const out = str(o, "write") ?? path;
        writeFileSync(out, stringifyArchitecture(fixed));
        print(`\nApplied ${applied.length} fix(es) to **${out}** (${patches.length} patch(es)). Re-run \`preflight review ${out}\` to see what remains.`);
      }
      return r.findings.some((f) => f.severity === "critical") ? 2 : 0;
    },
  },
  optimize: {
    summary: "Find the cheapest config meeting headroom + SLOs",
    usage: "preflight optimize <spec.yaml> [--scenario s] [--headroom 0.7] [--verify N] [--write out.yaml]",
    options: { ...scenarioOpt, headroom: { type: "string" }, verify: { type: "string" }, write: { type: "string" } },
    run(pos, o) {
      const { arch, spec } = load(pos[0]);
      const res = optimize(spec, { scenario: str(o, "scenario"), headroom: str(o, "headroom") ? parseRatio(str(o, "headroom")!) : undefined, verifyRuns: int(o, "verify", 0) });
      emit(o, formatOptimize(res, arch.settings.currency), res);
      if (str(o, "write")) {
        writeFileSync(str(o, "write")!, stringifyArchitecture(res.spec));
        info(`wrote ${str(o, "write")}`);
      }
      return res.feasible ? 0 : 2;
    },
  },
  compare: {
    summary: "Compare alternative designs (Pareto cost vs risk)",
    usage: "preflight compare <a.yaml> <b.yaml> [...] [--scenario s] [--runs N]",
    options: { ...scenarioOpt, runs: { type: "string", short: "n" } },
    run(pos, o) {
      if (pos.length < 2) throw new CliError("give at least two specs");
      const archs = pos.map((p) => load(p).arch);
      const res = compareArchitectures(archs, { scenario: str(o, "scenario"), runs: int(o, "runs", 0) });
      emit(o, formatCompare(res, archs[0].settings.currency), res);
      return 0;
    },
  },
  diff: {
    summary: "Architecture CI: behaviour diff between two versions",
    usage: "preflight diff <base.yaml> <head.yaml> [--scenario s ...] [--runs N] [--max-cost-increase 20%] [--out report.md]",
    options: { scenario: { type: "string", short: "s", multiple: true }, runs: { type: "string", short: "n" }, "max-cost-increase": { type: "string" }, out: { type: "string" }, json: { type: "boolean" }, md: { type: "boolean" } },
    run(pos, o) {
      if (pos.length < 2) throw new CliError("usage: preflight diff <base.yaml> <head.yaml>");
      const base = load(pos[0]).arch;
      const head = load(pos[1]).arch;
      const scen = o.scenario as string[] | undefined;
      const d = diffArchitectures(base, head, { scenarios: scen, runs: int(o, "runs", 0), maxCostIncrease: str(o, "max-cost-increase") ? parseRatio(str(o, "max-cost-increase")!) : undefined });
      if (str(o, "out")) writeFile(str(o, "out")!, d.markdown);
      emit(o, d.markdown, d);
      return d.failed ? 1 : 0;
    },
  },
  runway: {
    summary: "When does growth break the design?",
    usage: "preflight runway <spec.yaml> [--growth 6%] [--months 36]",
    options: { ...scenarioOpt, growth: { type: "string" }, months: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const r = runway(arch, { scenario: str(o, "scenario"), growth: str(o, "growth") ? parseRatio(str(o, "growth")!) : undefined, months: str(o, "months") ? int(o, "months", 24) : undefined });
      emit(o, formatRunway(r, arch.settings.currency), r);
      return 0;
    },
  },
  stress: {
    summary: "Load ladder: how much more traffic the design takes, and what breaks first",
    usage: "preflight stress <spec.yaml> [--max 20] [--scenario s] [--json]",
    options: { ...scenarioOpt, max: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const r = loadLadder(arch, { scenario: str(o, "scenario"), max: str(o, "max") ? Number(str(o, "max")) : undefined });
      emit(o, formatLadder(r), r);
      return r.maxSustainable < 1 ? 2 : 0;
    },
  },
  budget: {
    summary: "Where an SLO is spent: latency, staleness or deadline broken down hop by hop",
    usage: "preflight budget <spec.yaml> [slo] [--scenario s] [--json]",
    options: { ...scenarioOpt },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const names = pos[1] ? [pos[1]] : arch.slos.filter((s) => s.type === "latency" || s.type === "freshness" || s.type === "deadline").map((s) => s.name);
      if (!names.length) throw new CliError("no latency, freshness or deadline SLO in this spec");
      const peak = analyze(arch, { scenario: str(o, "scenario"), load: "peak" });
      const r = names.map((n) => sloBudget(arch, n, { peak }));
      emit(o, r.map(formatSloBudget).join("\n\n"), r);
      return r.every((b) => b.pass) ? 0 : 2;
    },
  },
  guarantees: {
    summary: "Delivery guarantees: exactly-once vs at-least-once per destination, duplicates/month, ordering",
    usage: "preflight guarantees <spec.yaml> [--restarts 4] [--scenario s] [--json]",
    options: { ...scenarioOpt, restarts: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const g = guarantees(arch, { scenario: str(o, "scenario"), restartsPerMonth: str(o, "restarts") ? Number(str(o, "restarts")) : undefined });
      emit(o, formatGuarantees(g), g);
      return g.destinations.some((d) => d.ordering.staleOverwrite || (d.sideEffect && d.visibleDuplicatesPerMonth >= 1)) ? 2 : 0;
    },
  },
  costs: {
    summary: "Cost allocation: cost per data product, per team and per unit (showback / chargeback)",
    usage: "preflight costs <spec.yaml> [--scenario s] [--json]",
    options: { ...scenarioOpt },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const r = costAllocation(arch, { scenario: str(o, "scenario") });
      emit(o, formatCostAllocation(r), r);
      return 0;
    },
  },
  backfill: {
    summary: "Plan a backfill / replay: safe rate, duration, cost and impact on live SLOs",
    usage: "preflight backfill <spec.yaml> --from <component> (--history 90d | --records 2B) [--via consumer] [--rate 5k/s] [--json]",
    options: { ...scenarioOpt, from: { type: "string" }, via: { type: "string" }, history: { type: "string" }, records: { type: "string" }, rate: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const from = str(o, "from");
      if (!from) throw new CliError("--from <component> is required (the topic, table or bucket the history is read from)");
      if (!str(o, "history") && !str(o, "records")) throw new CliError("give --history (e.g. 90d) or --records (e.g. 2B)");
      const p = planBackfill(arch, {
        scenario: str(o, "scenario"),
        from,
        via: str(o, "via"),
        history: str(o, "history") ? parseDuration(str(o, "history")!) : undefined,
        records: str(o, "records") ? parseRate(str(o, "records")!.replace(/\/s$/, "")) : undefined,
        rate: str(o, "rate") ? parseRate(str(o, "rate")!) : undefined,
      });
      emit(o, formatBackfill(p), p);
      return p.sloImpact.every((s) => s.pass) ? 0 : 2;
    },
  },
  exit: {
    summary: "Cloud exit: build the self-hosted twin of a design on Hetzner, DigitalOcean, OVHcloud or own hardware, with the migration plan",
    usage: "preflight exit <spec.yaml> [--to hetzner|digitalocean|ovh|bare_metal] [--labour 75] [--engineers 2] [--write out.yaml] [--json]",
    options: { ...scenarioOpt, to: { type: "string" }, labour: { type: "string" }, engineers: { type: "string" }, write: { type: "string", short: "w" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const provider = (str(o, "to") ?? "hetzner") as ExitProvider;
      if (!EXIT_PROVIDERS[provider]) throw new CliError(`unknown provider "${provider}" (use ${Object.keys(EXIT_PROVIDERS).join(", ")})`);
      const labour = str(o, "labour") ? Number(str(o, "labour")) : undefined;
      const ex = cloudExit(arch, { provider, labourRate: labour, scenario: str(o, "scenario") });
      const r = resolveArchitecture(ex.spec);
      if (!r.arch) throw new CliError(`generated design is invalid: ${r.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`);
      const plan = planMigration(arch, r.arch, { scenario: str(o, "scenario"), engineers: str(o, "engineers") ? int(o, "engineers", 2) : undefined, labourRate: labour });
      const out = str(o, "write");
      if (out) {
        writeFile(out, stringifyArchitecture(ex.spec));
        info(`wrote ${out}: try \`preflight hosting ${out}\` and \`preflight generate ${out} -t selfhost -o out/\``);
      }
      emit(o, `${formatExit(ex)}\n\n${formatMigration(plan)}`, { exit: ex, plan });
      return 0;
    },
  },
  migrate: {
    summary: "Migration plan between two designs: phases, effort, dual-running cost, break-even, risks",
    usage: "preflight migrate <current.yaml> <target.yaml> [--engineers 2] [--labour 90] [--dual-run 2] [--json]",
    options: { ...scenarioOpt, engineers: { type: "string" }, labour: { type: "string" }, "dual-run": { type: "string" } },
    run(pos, o) {
      const a = load(pos[0]).arch;
      if (!pos[1]) throw new CliError("missing <target.yaml>");
      const b = load(pos[1]).arch;
      const plan = planMigration(a, b, {
        scenario: str(o, "scenario"),
        engineers: str(o, "engineers") ? int(o, "engineers", 2) : undefined,
        labourRate: str(o, "labour") ? Number(str(o, "labour")) : undefined,
        dualRunWeeks: str(o, "dual-run") ? int(o, "dual-run", 2) : undefined,
      });
      emit(o, formatMigration(plan), plan);
      return 0;
    },
  },
  blast: {
    summary: "Blast radius of a component outage",
    usage: "preflight blast <spec.yaml> <component> [--duration 1h]",
    options: { ...scenarioOpt, duration: { type: "string", short: "d" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      if (!pos[1]) throw new CliError("missing <component>");
      const b = blastRadius(arch, pos[1], parseDuration(str(o, "duration") ?? "1h"), { scenario: str(o, "scenario") });
      emit(o, formatBlast(b, arch.settings.currency), b);
      return 0;
    },
  },
  sensitivity: {
    summary: "Which uncertain inputs move cost/risk the most",
    usage: "preflight sensitivity <spec.yaml> [--metric cost|maxRho|<slo>]",
    options: { ...scenarioOpt, metric: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const s = sensitivity(arch, { scenario: str(o, "scenario"), metric: str(o, "metric") });
      emit(o, formatSensitivity(s), s);
      return 0;
    },
  },
  governance: {
    summary: "PII lineage, GDPR erasure plan, Art. 30 register",
    usage: "preflight governance <spec.yaml> [--register out.md]",
    options: { json: { type: "boolean" }, md: { type: "boolean" }, register: { type: "string" } },
    run(pos, o) {
      const { arch } = load(pos[0]);
      const lin = lineage(arch);
      const plans = dsarPlan(arch, lin);
      const md = [
        "### Personal data lineage",
        "",
        "| Component | Classification | Unmasked PII from | Location |",
        "|---|---|---|---|",
        ...[...lin.values()].filter((e) => e.piiOrigins.length || e.maskedOrigins.length).map((e) => `| ${e.label} | ${e.classification} | ${e.piiOrigins.join(", ") || "-"} | ${e.region}${e.external ? " (external)" : ""} |`),
        "",
        "### Right to erasure (GDPR Art. 17)",
        "",
        ...plans.flatMap((p) => [`**${p.origin}** ${p.compliant ? "✅" : "❌"} ${p.summary}`, "", ...p.steps.map((s) => `- ${s.component}: ${s.method} — ${formatDuration(s.timeToErase)} (${s.note})`), ""]),
      ].join("\n");
      if (str(o, "register")) writeFile(str(o, "register")!, article30Register(arch, lin));
      emit(o, md, { lineage: [...lin.values()], erasure: plans });
      return plans.every((p) => p.compliant) ? 0 : 2;
    },
  },
  import: {
    summary: "Build a twin from dbt / Terraform state / OpenLineage",
    usage: "preflight import <dbt|terraform|openlineage|auto> <file> [--run-results run_results.json] [--warehouse-size M] [--deadline 06:00] [--out spec.yaml]",
    options: { "run-results": { type: "string" }, "warehouse-size": { type: "string" }, deadline: { type: "string" }, schedule: { type: "string" }, out: { type: "string", short: "o" }, json: { type: "boolean" } },
    run(pos, o) {
      let kind = pos[0];
      const file = pos[1];
      if (!kind || !file) throw new CliError("usage: preflight import <dbt|terraform|openlineage|auto> <file>");
      const raw = readFileSync(file, "utf8");
      if (kind === "auto") {
        const f = detectFormat(raw);
        kind = f === "dbt-manifest" ? "dbt" : f === "terraform-state" ? "terraform" : f === "openlineage" ? "openlineage" : "";
        if (!kind) throw new CliError("could not detect the file format");
      }
      const r =
        kind === "dbt"
          ? importDbt(JSON.parse(raw), str(o, "run-results") ? JSON.parse(readFileSync(str(o, "run-results")!, "utf8")) : undefined, { warehouseSize: str(o, "warehouse-size"), deadline: str(o, "deadline"), schedule: str(o, "schedule") })
          : kind === "terraform"
            ? importTerraformState(JSON.parse(raw))
            : kind === "openlineage"
              ? importOpenLineage(parseOpenLineage(raw))
              : (() => {
                  throw new CliError(`unknown import kind "${kind}"`);
                })();
      const yaml = stringifyArchitecture(r.spec);
      if (str(o, "out")) writeFile(str(o, "out")!, yaml);
      if (o.json) printJson(r);
      else {
        print(`### Imported: ${r.summary}`);
        for (const w of r.warnings) print(`> ⚠️ ${w}`);
        if (r.unmapped.length) print(`> Unmapped: ${r.unmapped.slice(0, 15).join(", ")}${r.unmapped.length > 15 ? "…" : ""}`);
        if (!str(o, "out")) process.stdout.write("\n" + yaml);
        else print(`Wrote **${str(o, "out")}**. Next: \`preflight review ${str(o, "out")}\``);
      }
      return 0;
    },
  },
  calibrate: {
    summary: "Calibrate the twin (usl | observe | backtest | cost)",
    usage:
      "preflight calibrate usl <spec.yaml> <component> --data loadtest.csv [--write]\n" +
      "  preflight calibrate observe <spec.yaml> <component> --throughput 45k/s --utilization 60% [--monthly-cost 850] [--write]\n" +
      "  preflight calibrate backtest <spec.yaml> --metrics metrics.csv\n" +
      "  preflight calibrate cost <spec.yaml> --focus billing.csv [--write]",
    options: { data: { type: "string" }, throughput: { type: "string" }, utilization: { type: "string" }, "monthly-cost": { type: "string" }, metrics: { type: "string" }, focus: { type: "string" }, write: { type: "boolean" }, json: { type: "boolean" } },
    run(pos, o) {
      const mode = pos[0];
      const { arch, spec, path } = load(pos[1]);
      const save = (patches: Parameters<typeof applyPatches>[1]) => {
        if (!o.write || !patches.length) return;
        writeFileSync(path, stringifyArchitecture(applyPatches(spec, patches)));
        print(`Updated **${path}** with ${patches.length} calibrated value(s).`);
      };
      if (mode === "usl") {
        if (!pos[2] || !str(o, "data")) throw new CliError("usage: preflight calibrate usl <spec> <component> --data loadtest.csv");
        const rows = parseCsv(readFileSync(str(o, "data")!, "utf8"));
        const fit = fitUsl(rows.map((r) => ({ n: Number(r.instances ?? r.n ?? r.parallelism), throughput: Number(r.throughput) })));
        print(
          `### USL fit for \`${pos[2]}\`\n\nλ (1 instance) **${fit.lambda1.toFixed(0)}/s**, contention σ ${fit.sigma.toFixed(4)}, coherency κ ${fit.kappa.toFixed(6)}, R² ${fit.r2.toFixed(4)} (${fit.points} points).\n${Number.isFinite(fit.peakInstances) ? `Throughput peaks at **${fit.peakInstances.toFixed(0)} instances** (${fit.peakThroughput.toFixed(0)}/s): adding more makes it slower.` : "No retrograde scaling detected."}`,
        );
        save(uslPatches(arch, pos[2], fit));
        return 0;
      }
      if (mode === "observe") {
        if (!pos[2]) throw new CliError("missing <component>");
        const r = calibrateFromObservation(arch, pos[2], {
          throughput: str(o, "throughput") ? parseRate(str(o, "throughput")!) : undefined,
          utilization: str(o, "utilization") ? parseRatio(str(o, "utilization")!) : undefined,
          monthlyCost: str(o, "monthly-cost") ? Number(str(o, "monthly-cost")) : undefined,
        });
        print(r.notes.map((n) => `- ${n}`).join("\n") || "Nothing to calibrate (give --throughput with --utilization, and/or --monthly-cost).");
        save(r.patches);
        return 0;
      }
      if (mode === "backtest") {
        if (!str(o, "metrics")) throw new CliError("missing --metrics metrics.csv");
        const r = backtest(arch, readFileSync(str(o, "metrics")!, "utf8"));
        if (o.json) printJson(r);
        else print([`### Backtest over ${formatDuration(r.horizon)}`, "", r.summary, "", "| Component | Metric | Points | Error (MAPE) | Bias |", "|---|---|---|---|---|", ...r.metrics.map((m) => `| ${m.component} | ${m.metric} | ${m.points} | ${(m.mape * 100).toFixed(1)}% | ${m.bias >= 0 ? "+" : ""}${(m.bias * 100).toFixed(1)}% |`)].join("\n"));
        return 0;
      }
      if (mode === "cost") {
        if (!str(o, "focus")) throw new CliError("missing --focus billing.csv");
        const r = calibrateCostFromFocus(arch, readFileSync(str(o, "focus")!, "utf8"));
        if (o.json) printJson(r);
        else print([`### Cost calibration (FOCUS)`, "", r.summary, "", "| Component | Observed/month | Modelled/month | Factor | Matched by |", "|---|---|---|---|---|", ...r.components.map((x) => `| ${x.component} | ${x.observed.toFixed(0)} | ${x.modelled.toFixed(0)} | ×${x.factor.toFixed(2)} | ${x.matchedBy} |`)].join("\n"));
        save(r.patches);
        return 0;
      }
      throw new CliError("mode must be usl, observe, backtest or cost");
    },
  },
  generate: {
    summary: "Generate Terraform, Compose, dbt, DAGs, alerts, runbooks…",
    usage: `preflight generate <spec.yaml> [--target ${TARGETS.join("|")}|all ...] [--out dir] [--scale 1%]`,
    options: { target: { type: "string", short: "t", multiple: true }, out: { type: "string", short: "o" }, scale: { type: "string" }, list: { type: "boolean" } },
    run(pos, o) {
      if (o.list) {
        print(["| Target | Description |", "|---|---|", ...TARGETS.map((t) => `| ${t} | ${TARGET_DESCRIPTIONS[t]} |`)].join("\n"));
        return 0;
      }
      const { arch } = load(pos[0]);
      const t = (o.target as string[] | undefined) ?? ["all"];
      const targets: Target[] | "all" = t.includes("all") ? "all" : (t.filter((x) => (TARGETS as readonly string[]).includes(x)) as Target[]);
      const bad = t.filter((x) => x !== "all" && !(TARGETS as readonly string[]).includes(x));
      if (bad.length) throw new CliError(`unknown target(s): ${bad.join(", ")} (use --list)`);
      const sim = simulate(arch, { deterministic: true, noSeries: true });
      const bundle = generate(arch, targets, { scale: str(o, "scale") ? parseRatio(str(o, "scale")!) : undefined, sim });
      const out = str(o, "out") ?? `generated/${arch.name}`;
      for (const [p, content] of Object.entries(bundle.files)) writeFile(join(out, p), content);
      print(`Generated **${Object.keys(bundle.files).length} files** in \`${out}\` (${bundle.targets.join(", ")}).`);
      return 0;
    },
  },
  design: {
    summary: "AI architect: requirements → verified candidate designs (Claude)",
    usage: 'preflight design "<requirements>" [--file req.md] [--out dir] [--model claude-opus-5-5] [--effort high] [--runs 12]',
    options: { file: { type: "string", short: "f" }, out: { type: "string", short: "o" }, model: { type: "string" }, effort: { type: "string" }, runs: { type: "string" }, "no-fallbacks": { type: "boolean" } },
    async run(pos, o) {
      const req = str(o, "file") ? readFileSync(str(o, "file")!, "utf8") : pos.join(" ");
      if (!req.trim()) throw new CliError('give requirements: preflight design "50k events/s, fraud alerts < 2s, EU, ≤ €8k/month"');
      const { designArchitecture } = await import("@preflight/agent");
      let atLineStart = true;
      const result = await designArchitecture(req, {
        model: str(o, "model"),
        effort: str(o, "effort") as never,
        runs: int(o, "runs", 12),
        fallbacks: !o["no-fallbacks"],
        onEvent: (e) => {
          if (e.type === "text") {
            process.stdout.write(c.dim(e.text));
            atLineStart = e.text.endsWith("\n");
          } else if (e.type === "tool_call") {
            process.stdout.write(`${atLineStart ? "" : "\n"}${c.cyan("⚙")} ${e.summary}\n`);
            atLineStart = true;
          } else if (e.type === "tool_result" && !e.ok) process.stdout.write(`  ${c.yellow("↳")} ${e.summary}\n`);
          else if (e.type === "status") info(e.message);
        },
      });
      const out = str(o, "out") ?? `designs/${new Date().toISOString().slice(0, 10)}`;
      for (const cand of result.candidates) writeFile(join(out, `${cand.name}.yaml`), cand.specYaml);
      writeFile(join(out, "ADR.md"), result.adr);
      print(`\n${formatCompare(result.comparison, "USD")}\n\nAgent recommendation: **${result.recommended}**. Wrote ${result.candidates.length} spec(s) + ADR.md to \`${out}\` (${result.iterations} turns, ${result.usage.inputTokens + result.usage.outputTokens} tokens, ${result.usage.cacheReadTokens} cache reads).`);
      return 0;
    },
  },
  catalog: {
    summary: "List component types and products (or describe one)",
    usage: "preflight catalog [type|product] [--products] [--json]",
    options: { json: { type: "boolean" }, products: { type: "boolean" } },
    run(pos, o) {
      if (pos[0]) {
        const preset = getPreset(pos[0]);
        const t = getComponentType(preset ? preset.type : pos[0]);
        if (!t) throw new CliError(`unknown type or product "${pos[0]}"`);
        const head = preset
          ? [
              `### ${preset.title} (\`${preset.id}\`)`,
              "",
              `${preset.description} Vendor: ${preset.vendor} · ${CLOUD_LABELS[preset.cloud]}. Modelled as \`${t.type}\` (${t.title}).`,
              preset.params ? `\nPreset defaults: ${Object.entries(preset.params).map(([k, v]) => `\`${k}\`=${typeof v === "object" ? `price \`${v.price}\`${v.times ? ` × ${v.times.toFixed(3)}` : ""}` : String(v)}`).join(", ")}.` : "",
              preset.prices ? `\nVendor prices: ${Object.entries(preset.prices).map(([a, b]) => `\`${a}\` → \`${b}\``).join(", ")}.` : "",
              preset.pricing ? `\nPricing note: ${preset.pricing}` : "",
              "",
              `#### Behaviour model: ${t.type}`,
            ]
          : [`### ${t.type}: ${t.title}`];
        const md = [...head, "", t.description, "", `Examples: ${t.examples.join(", ")}. Ports: out${t.ports.length ? ", " + t.ports.join(", ") : ""}.`, "", "| Param | Kind | Default | Description |", "|---|---|---|---|", ...t.params.map((p) => `| ${p.key}${p.tunable ? " ⚙" : ""} | ${p.kind} | ${p.default === undefined || p.default === "" ? "-" : String(p.default)} | ${p.description}${p.uncertainty ? ` (±${Math.round(p.uncertainty * 100)}%)` : ""} |`), "", ...t.failureModes.map((f) => `- **${f.title}**: ${f.symptom} → ${f.mitigation}`)].join("\n");
        emit(o, md, preset ? { product: preset, type: t } : t);
        return 0;
      }
      const presets = listPresets();
      if (o.products) {
        const md = CATEGORIES.map((cat) => {
          const rows = presets.filter((p) => p.category === cat.id);
          return rows.length ? `### ${cat.label}\n\n| Product | Id | Cloud | Model |\n|---|---|---|---|\n${rows.map((p) => `| ${p.title} | \`${p.id}\` | ${CLOUD_LABELS[p.cloud]} | \`${p.type}\` |`).join("\n")}` : "";
        })
          .filter(Boolean)
          .join("\n\n");
        emit(o, `${md}\n\n${presets.length} products. Use the id as a component \`type\`.`, presets);
        return 0;
      }
      const types = listComponentTypes();
      const md = Object.entries(FAMILY_LABELS)
        .map(([fam, label]) => {
          const rows = types.filter((t) => t.family === fam);
          return rows.length ? `### ${label}\n\n| Type | What | Products |\n|---|---|---|\n${rows.map((t) => `| \`${t.type}\` | ${t.title} | ${presets.filter((p) => p.type === t.type).length} |`).join("\n")}` : "";
        })
        .filter(Boolean)
        .join("\n\n");
      emit(o, `${md}\n\n${types.length} behaviour models, ${presets.length} products. \`preflight catalog --products\` lists products; \`preflight catalog <type|product>\` shows parameters.`, catalogSummary());
      return 0;
    },
  },
  prices: {
    summary: "Show the price book with provenance",
    usage: "preflight prices [--json]",
    options: { json: { type: "boolean" } },
    run(_pos, o) {
      const ps = listPrices();
      emit(o, ["| Key | USD | Unit | Source | Confidence |", "|---|---|---|---|---|", ...ps.map((p) => `| \`${p.key}\` | ${p.usd} | ${p.unit} | ${p.source} (${p.asOf}) | ${p.confidence} |`), "", "Override any price per spec with `settings.prices`, or calibrate whole components with `preflight calibrate cost`."].join("\n"), ps);
      return 0;
    },
  },
  schema: {
    summary: "Print the spec JSON Schema (for editors / YAML LSP)",
    usage: "preflight schema > preflight.schema.json",
    run() {
      printJson(architectureJsonSchema());
      return 0;
    },
  },
  serve: {
    summary: "Run the web studio (+ AI architect API)",
    usage: "preflight serve [--port 4173] [--host 127.0.0.1]",
    options: { port: { type: "string", short: "p" }, host: { type: "string" } },
    async run(_pos, o) {
      const { startServer } = await import("./server");
      await startServer({ port: int(o, "port", 4173), host: str(o, "host") ?? "127.0.0.1" });
      return new Promise<number>(() => {});
    },
  },
  mcp: {
    summary: "Run the MCP server on stdio (Claude Code, Cursor, …)",
    usage: "preflight mcp   # e.g. claude mcp add preflight -- npx tsx apps/cli/src/main.ts mcp",
    async run() {
      const { startStdioServer } = await import("@preflight/mcp");
      await startStdioServer({ root: process.cwd(), examplesDir: join(REPO_ROOT, "examples") });
      return new Promise<number>(() => {});
    },
  },
};

function help(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((k) => k.length));
  return [
    `${c.bold("preflight")} — simulate, verify and ship data architectures before you build them`,
    "",
    ...Object.entries(COMMANDS).map(([k, v]) => `  ${c.cyan(k.padEnd(width))}  ${v.summary}`),
    "",
    `Run ${c.cyan("preflight <command> --help")} for options. Exit codes: 0 ok, 1 invalid/regression, 2 SLO or critical finding.`,
  ].join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    process.stdout.write(help() + "\n");
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    process.stdout.write("preflight 0.1.0\n");
    return 0;
  }
  const command = COMMANDS[cmd];
  if (!command) {
    error(`unknown command "${cmd}"`);
    process.stdout.write(help() + "\n");
    return 1;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(`${command.summary}\n\nUsage: ${command.usage}\n`);
    return 0;
  }
  try {
    const { values, positionals } = parseArgs({ args: rest, options: command.options ?? {}, allowPositionals: true, strict: true });
    return await command.run(positionals, values as Opts);
  } catch (e) {
    if (e instanceof CliError) error(e.message);
    else if (e instanceof Error && "code" in e && String((e as { code: unknown }).code).startsWith("ERR_PARSE_ARGS")) error(`${e.message}\nUsage: ${command.usage}`);
    else if (e instanceof Error && e.constructor.name.includes("Authentication")) error("Claude API authentication failed: set ANTHROPIC_API_KEY or run `ant auth login`.");
    else error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    return 1;
  }
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main(process.argv.slice(2)).then((code) => {
    if (!["serve", "mcp"].includes(process.argv[2] ?? "")) process.exit(code);
  });
}
