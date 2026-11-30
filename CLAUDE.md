# Preflight — notes for Claude

Monorepo (npm workspaces, TypeScript 7, ESM, no build step for Node: run TS with `tsx`).

- `packages/core`: everything that computes (spec → resolve → engine/analysis/optimize/calibrate/report). Must stay
  browser-safe: no `node:` imports.
- `packages/codegen`, `packages/importers`: pure functions returning file contents / specs.
- `packages/agent`: Claude architect (`@anthropic-ai/sdk` tool runner) + shared tool layer used by `packages/mcp`.
- `apps/cli`: `src/main.ts` (all commands, exported `main(argv)`), `src/server.ts` (studio + `/api/agent`).
- `apps/web`: Vite + React 19 + @xyflow/react 12 + zustand; heavy work in `src/engine.worker.ts`. Routes (tiny router in
  `src/router.ts`): `/` landing page (`src/landing/`, must not import `@preflight/core`: it reads `landing/facts.json`),
  `/studio` the app (lazy chunk; `?template=<example>`, `?new=blank`, `#spec=` share links are consumed by `store.boot()`).

## Commands

```bash
npm test                     # vitest, all packages (~6 s; the landing-facts test replays simulator runs)
npm run typecheck            # node packages + web
npm run build:web            # apps/web/dist, served by `preflight serve`
npm run landing:facts        # regenerate apps/web/src/landing/facts.json after catalog/engine/example changes
npx tsx apps/cli/src/main.ts <command>
```

Install with `npm ci --legacy-peer-deps` (npm's arborist crashes on vitest peer sets otherwise).

## Conventions

- Component behaviour lives in the catalog (`packages/core/src/catalog/defs/*`): params with units, defaults,
  `uncertainty` priors, `tunable` ranges, failure modes, price keys, and a `model` (capacity/latency/cost/log/batch).
  The engine is generic; never special-case a component type in the engine.
- Every price is in `catalog/prices.ts` with source and confidence. No unlabelled magic numbers.
- Named products live in `catalog/presets.ts`: a base type plus default params and price remaps, never new physics.
  Vendor prices go in as price-book keys (`R("key")` params or `prices: { baseKey: vendorKey }`); say what is not
  modelled in `pricing`. `presets.test.ts` resolves every preset. Models must read prices via `priceOf(key, prices)`
  so remaps apply.
- Self-hosting: servers are `hosting.server` components (plans + prices in `catalog/hostplans.ts`); how a product runs
  on a server (image, ports, footprint, ops hours, backup method) lives in `catalog/selfhost.ts`. Shared hosting math
  (contention, traffic, backups) is in `hosting/model.ts` and used by both the analytic tier and the simulator;
  `hosting/analysis.ts` builds the report, `hosting/review.ts` the rules, `codegen/targets/selfhost.ts` the bundle.
  Placed components lose their own infra price (universal wrapper in `catalog/common.ts`); keep it that way.
- UI: Tailwind CSS v4 (tokens in `apps/web/src/styles.css`, `@theme inline`), primitives in
  `apps/web/src/components/ui.tsx` (cva + Radix). Icons: `lucide-react` (no emoji). Product tiles are monograms on the
  product colour, not logos. Look: warm paper/graphite neutrals, IBM Plex Sans/Mono (Plex Serif italic only for landing
  accents), ink `primary` for buttons, one signal-orange `accent` for the main action per screen; no indigo/violet.
- Audience is data engineers and architects: use the standard terms (SLO, utilization, p99 latency, consumer lag,
  Monte Carlo, scenario, baseline) and back every one with an entry in `apps/web/src/glossary.ts` shown via
  `<InfoTip term="…">`. No aviation metaphors in copy beyond the product name and the "preflight check".
  Spots the onboarding tour points at carry `data-tour="…"` (see `studio/Tour.tsx`); keep them when refactoring.
- Studio replay: `Run simulation` autoplays (global loop in `Studio.tsx`, speed `playSpeed`); `ReplayHud` shows live
  status then the verdict; the Scenarios tab (`MatrixPanel`, `store.runMatrix`) simulates every scenario. Status words
  everywhere: PASS / SLO MISS / DATA LOSS (`matrixRow` in `store.ts`, mirrored in landing facts).
- Designs persist in localStorage (`designs.ts`, autosaved by a store subscription); imports, templates and AI
  candidates always open as a new design. Canvas notes are `spec.notes` (visual only, the engine ignores them).
- Landing motion lives in `landing/scenes.ts` (canvas draw factories run by `<Scene>` in `landing/anim.tsx`, which pauses
  off-screen and draws a still frame for reduced motion). Scenes are illustrations; the "Preflight models →" lines in
  `Anatomy.tsx` must stay true to what the engine models.
- The landing's flight recorder, departures board, hero "simulated" tabs and checklist replay seeded simulator runs
  stored in facts.json; the hero "On paper" tab and the CI card are the instant analytic estimate. Keep that split.
- Landing numbers come from `landing/computeFacts.ts`; `apps/web/test/landing-facts.test.ts` fails when facts.json is
  stale. Never hand-type a product/engine number into the landing page.
- Analytic and simulated monthly costs must agree (test in `engine.test.ts`).
- New physics needs a test against a closed form (queueing theory, conservation, linear backlog growth).
- Reports are Markdown (`report/format.ts`), reused by CLI (rendered to ANSI), MCP, agent and CI.
