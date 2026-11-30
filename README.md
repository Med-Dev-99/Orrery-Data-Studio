# Orrery Data Studio

**Break your data platform before production does.**

[![CI/CD](https://github.com/Med-Dev-99/Orrery-Data-Studio/actions/workflows/ci.yml/badge.svg)](https://github.com/Med-Dev-99/Orrery-Data-Studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Live:** [orrery.mohamedelkorchi.com](https://orrery.mohamedelkorchi.com). The simulator runs in your browser and
your designs stay there.

Orrery is an architecture simulator for data engineers and data architects. You describe an architecture (or import the one you
already run); Orrery simulates it under realistic traffic, incidents and growth, shows what breaks and what it
costs, finds the cheapest configuration that meets your SLOs, generates the infrastructure and pipeline code, and
checks every pull request for behavioural regressions. An AI architect (Claude) designs candidates and must prove
every claim with the simulator.

```
  your platform (dbt, Terraform, OpenLineage, bills) ──▶ IMPORT ──▶ TWIN ──▶ SIMULATE ◀──▶ AI ARCHITECT
                                                           ▲                   │ proposes · simulator verifies
                                            CALIBRATE ◀────┘                   ▼
                               (load tests, telemetry, FOCUS bills)     GENERATE ──▶ PR: Terraform, dbt, DAGs,
                                                                                     alerts, runbooks · CI diff
```

## Screenshots

| Landing page | Studio: start screen |
|---|---|
| ![Landing page with the live fraud-detection pipeline](docs/screenshots/landing.png) | ![Start screen: blank canvas, templates, import, AI architect](docs/screenshots/start-screen.png) |
| **Studio: simulation replay** (Black Friday, live HUD and incident timeline) | **Scenario matrix** (every scenario simulated, PASS / SLO MISS / DATA LOSS) |
| ![Simulation replay in the studio](docs/screenshots/studio-replay.png) | ![Scenario matrix split-flap board](docs/screenshots/scenario-matrix.png) |
| **Guided tour** on first visit | **Incident replay** on the landing page (real simulator output) |
| ![Guided tour step](docs/screenshots/guided-tour.png) | ![Scroll-driven incident replay](docs/screenshots/incident-replay.png) |

## Setup

### With Docker (quickest)

Requirements: Docker 24+ (Docker Compose v2 for the compose route).

```bash
git clone https://github.com/Med-Dev-99/Orrery-Data-Studio.git
cd Orrery-Data-Studio
docker compose up -d --build       # http://localhost:4173 (landing) · http://localhost:4173/studio
```

To enable the AI architect, export `ANTHROPIC_API_KEY` before `docker compose up`. Change the host port with
`ORRERY_HOST_PORT=8080 docker compose up -d`.

The image's entrypoint is the CLI, so the same image runs any command or the MCP server:

```bash
docker build -t orrery-data-studio .
docker run --rm -p 4173:4173 orrery-data-studio                                   # studio (default command)
docker run --rm -v "$PWD/examples:/work:ro" orrery-data-studio review /work/realtime-fraud.yaml
docker run --rm -v "$PWD/examples:/work:ro" orrery-data-studio simulate /work/realtime-fraud.yaml -s black_friday -n 30
docker run --rm -i orrery-data-studio mcp                                         # MCP over stdio
```

The container runs as a non-root user, has a healthcheck on `/api/health`, and the compose service uses a read-only
filesystem with `no-new-privileges`.

### From source

**Requirements:** Node.js 22 or newer (tested on 23.11), npm 10+, Git. No database or cloud account needed.

```bash
git clone https://github.com/Med-Dev-99/Orrery-Data-Studio.git
cd Orrery-Data-Studio
npm ci --legacy-peer-deps          # the flag is required (npm's resolver trips on vitest peer sets)
```

**Run the web studio**

```bash
npm run build:web                  # builds apps/web/dist
npm run serve                      # http://127.0.0.1:4173 (landing) · http://127.0.0.1:4173/studio (studio)
```

For development with hot reload, run `npm run dev:web` (Vite, http://localhost:5173) and keep `npm run serve` running
alongside if you need the `/api/agent` endpoint.

**Use the CLI**

```bash
npx tsx apps/cli/src/main.ts --help
alias orrery="npx tsx apps/cli/src/main.ts"   # optional shortcut used in the examples below
```

**Optional: AI architect.** Export an Anthropic API key before `npm run serve` (studio) or `orrery design` (CLI):

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

**Optional: MCP server** for Claude Code, Cursor and other MCP clients: `npm run mcp` (stdio).

**Check everything works**

```bash
npm test            # vitest, all packages
npm run typecheck   # node packages + web app
```

Designs created in the studio are saved in your browser (localStorage); nothing is uploaded. Share links encode the
whole design in the URL.

## 60-second tour

```bash
npm ci --legacy-peer-deps
alias orrery="npx tsx apps/cli/src/main.ts"

orrery review   examples/realtime-fraud.yaml                       # design review with auto-fixes
orrery simulate examples/realtime-fraud.yaml -s black_friday -n 30 # Monte Carlo: SLO pass probabilities, cost ranges
orrery optimize examples/realtime-fraud.yaml --verify 6 --write /tmp/opt.yaml
orrery diff     examples/realtime-fraud.yaml /tmp/opt.yaml         # the PR comment CI would post
orrery generate examples/realtime-fraud.yaml --out generated/      # Terraform, Compose, Kafka, alerts, runbooks, ADR

orrery hosting  examples/selfhosted-saas.yaml                      # three Hetzner servers: fit, disk runway, backups, TCO
orrery generate examples/selfhosted-saas.yaml -t selfhost -o out/  # Compose per server, Caddy, restic, Ansible, Terraform

npm run build:web && orrery serve                                  # home page http://127.0.0.1:4173, studio at /studio
```

What you will see on the fraud example: the analytic estimate says the fraud-alert p99 is 932 ms, yet Monte Carlo shows
the SLO holds on only ~10% of days, because bursts at 81% utilisation build queues. The review flags the hot Flink
job; the optimizer raises parallelism to 20 **and** downsizes an idle database (net −5% cost); Monte Carlo then
verifies 100%. On `black_friday` the ingestion API throttles at 3× traffic and ~100M events are dropped at the
producers — visible minute by minute in the studio's replay.

On the self-hosted example (a SaaS on three Hetzner servers): the report shows each server's CPU, memory, disk and
traffic at peak, that ClickHouse grows ~9 GB/day and fills the data server in 7 days, and that the whole thing costs
$128/month in servers but ~$1,100 with 16 h/month of ops work priced at $60/h. Simulating `data_server_down` shows the
collector buffering for 8 minutes and then dropping 1.2M events.

## What makes it different

| | |
|---|---|
| **Physics, not boxes** | A cohort-based fluid simulator: exact FIFO delays at any tick size, backpressure through synchronous fan-out, per-consumer-group lag, retention loss, hot partitions from key skew, USL scaling, autoscaling lag and cold starts, retry storms, crashes with checkpoint replay, batch DAGs on shared warehouses with processor sharing and auto-suspend billing. Validated against queueing theory (M/M/1, Erlang C, Little's law) in the test suite. |
| **Answers as distributions** | Catalog defaults are priors with uncertainty; Monte Carlo samples them with traffic noise and failures and reports P(SLO), cost p10–p90 and P(data loss). Sensitivity analysis shows which assumption to calibrate first. |
| **447 products, 50 physics models** | Build with the products you actually run: Amazon MSK, Confluent Cloud, WarpStream, Event Hubs, Kinesis, Pub/Sub, Flink, Dataflow, Lambda, Cloud Run, Claude, DynamoDB, Cosmos DB, Bigtable, ClickHouse, OpenSearch, Pinecone, Snowflake, BigQuery, Databricks, Athena, Redshift, Airflow, Dagster, dbt, Looker, Hetzner, DigitalOcean, OVHcloud, Caddy, Traefik, Cloudflare, Coolify, k3s, restic, Prometheus, Grafana, Tailscale and 400 more across AWS, Google Cloud, Azure, SaaS and self-hosted. Each product is a behaviour model with real mechanics (Kafka partitions & retention, Kinesis 1 MB/s shards, DynamoDB 1,000 WCU partitions, search refresh intervals, Snowflake credits & concurrency, BigQuery on-demand vs slots, Iceberg small files, Firehose 5 KB billing, SaaS API quotas, LLM token limits) plus the vendor's own defaults and prices, each labelled with its source. |
| **Self-hosting, for real** | Servers are components. Place self-hosted products on a VPS, a dedicated server or a home lab and the simulator shares its vCPUs (noisy neighbours), memory (OOM kills), disk (fills up) and traffic quota (overage) between them; server outages take every resident down. Backups get RPO/RTO, ops hours become cost, and the review checks offsite backups, exposed databases, monitoring and VPN access. ~75 plans with sourced prices. See [docs/SELFHOSTING.md](docs/SELFHOSTING.md). |
| **Brownfield first** | Build the twin from dbt artifacts (measured durations), Terraform state (with wiring) or OpenLineage events; calibrate it with load tests (USL fit), production observations, backtests and FOCUS billing exports. |
| **Simulator-verified AI** | The architect agent drafts 2–3 candidates and runs validate → analyze → review → optimize → Monte Carlo on each before it may submit. Orrery re-verifies what it submits. |
| **Ships** | Terraform (canonical `terraform fmt` output), a self-host bundle (Compose per server, Caddy/NGINX, restic backups with systemd timers, Prometheus alerts, Ansible, cloud-init, Hetzner/DigitalOcean/Linode Terraform, runbook), a laptop-sized Docker Compose replica with a traffic generator and a measuring consumer whose CSV feeds the backtest, Kafka topics, k8s manifests, dbt, Airflow, Dagster, Prometheus alerts with SLO-derived thresholds, Grafana, runbooks, ADRs. |
| **Lives in your workflow** | CLI, web studio, MCP server for Claude Code / Cursor, and a GitHub Action that comments the behaviour diff on every PR. |

## Repository

| Path | What |
|---|---|
| `packages/core` | Spec, catalog, price book, simulation engine, Monte Carlo, analytic tier, review, optimizer, calibration, reports. Pure TypeScript (browser + Node). |
| `packages/codegen` | Artifact generators (Terraform via an HCL builder, self-host bundle, Compose, Kafka, k8s, dbt, Airflow, Dagster, alerts, runbooks, ADR). |
| `packages/importers` | dbt, Terraform state, OpenLineage importers + format detection. |
| `packages/agent` | The AI architect (Claude, tool runner over the simulator) and the shared tool layer. |
| `packages/mcp` | MCP server exposing the tools, resources (catalog, JSON Schema, examples) and a design prompt. |
| `apps/cli` | `orrery` CLI and the studio server (`serve`, `/api/agent` SSE). |
| `apps/web` | Home page (`/`) and studio (`/studio`, React, Tailwind CSS v4, Radix): start screen (blank canvas, templates, import, AI architect, designs saved in the browser), first-run guided tour, glossary, whiteboard canvas with sticky notes, quick-add (double-click or drop a connection on empty space) and semantic zoom, searchable product library, ⌘K command palette, server frames, design checklist and goal editor, live analysis, simulation replay, 30-run uncertainty, hosting report, cost cutter, GDPR, export, AI architect. |
| `integrations/github-action` | Architecture CI. |
| `examples/` | Six reference architectures (one self-hosted) + sample dbt/Terraform/OpenLineage/billing/load-test data. |
| `docs/` | [Engine & assumptions](docs/ENGINE.md) · [Spec reference](docs/SPEC.md) · [Self-hosting](docs/SELFHOSTING.md) · [AI & MCP](docs/AI.md) · [Roadmap](docs/ROADMAP.md) |

## CLI

| Command | |
|---|---|
| `init`, `validate`, `catalog [type\|product] [--products]`, `prices`, `schema` | Start, check, explore behaviour models, the 447 products and the price book (with provenance) |
| `analyze` | Instant steady-state analysis (utilisation, latency, cost) |
| `simulate [-n runs]` | One run or Monte Carlo; exit 2 if an SLO fails |
| `review [--fix]` | Findings with evidence; `--fix` applies auto-fixes |
| `hosting` | Self-hosting report: servers, fit at peak, disk runway, traffic, backups (RPO/RTO), exposure, TCO |
| `optimize [--headroom] [--verify N] [--write]` | Cheapest configuration that keeps headroom and SLOs |
| `compare a.yaml b.yaml …` | Pareto front of cost vs risk |
| `diff base.yaml head.yaml` | Architecture CI report; exit 1 on regressions |
| `runway`, `blast <component>`, `sensitivity`, `governance` | Growth runway, outage impact, tornado chart, GDPR lineage / erasure / Art. 30 |
| `import dbt|terraform|openlineage|auto` | Build a twin from what you run |
| `calibrate usl|observe|backtest|cost` | Fit to load tests, one observation, metrics, or a FOCUS bill |
| `generate [--target …]` | Deployable artifacts |
| `design "<requirements>"` | AI architect (needs `ANTHROPIC_API_KEY` or `ant auth login`) |
| `serve`, `mcp` | Studio + API, MCP server on stdio |

## AI architect and MCP

```bash
export ANTHROPIC_API_KEY=...        # or: ant auth login
orrery design "Mobile payments, 15k events/s, 3x Black Friday peaks, fraud alerts < 2 s p99, finance report by 06:00, EU data stays in the EU, ≤ €20k/month"

claude mcp add orrery -- npx tsx /path/to/repo/apps/cli/src/main.ts mcp   # Claude Code can now simulate before it changes infra
```

The agent uses Claude Opus 5.5 (`claude-opus-5-5`) through the Messages API tool runner with streaming, prompt
caching and server-side refusal fallbacks. Each design session costs real tokens (typically a few dozen tool turns);
see [docs/AI.md](docs/AI.md).

## Honest limits

Orrery's numbers are **model estimates**. Defaults come from public list prices and engineering heuristics, each
labelled with its source and confidence; uncertain defaults are sampled in Monte Carlo so ranges stay honest. The
engine is a fluid/queueing model, not a packet-level emulator: it captures throughput, queueing, backpressure,
batching, failures and billing, but not query plans, GC pauses or network topology. Calibrate the components that
matter (USL fits from load tests, `costFactor` from your bill, backtests from metrics) before betting money on a
number. See [docs/ENGINE.md](docs/ENGINE.md) for every assumption.

## Development

```bash
npm test            # 122 tests: physics, servers, products, analysis, codegen, importers, agent (scripted API), MCP, CLI
npm run typecheck   # TypeScript 7, strict
npm run dev:web     # studio with hot reload (run `npm run serve` alongside for /api)
```

## Deployment

Every push to `main` is tested (typecheck, 122 tests, web build), secret-scanned, built into one Docker image,
smoke-tested under production hardening, CVE-scanned, and deployed blue/green to the VPS behind
[orrery.mohamedelkorchi.com](https://orrery.mohamedelkorchi.com), with automatic rollback if the new release does not
serve its commit. Setup, operations and rollback: [deploy/README.md](deploy/README.md).

## License

[MIT](LICENSE) © 2026 Med-Dev-99

### Product logos

Product and vendor logos are trademarks of their owners, shown only to identify the products the catalog models. The
icon data comes from [SVG Logos](https://github.com/gilbarbara/logos) and [Simple Icons](https://simpleicons.org) (CC0),
[theSVG](https://github.com/glincker/thesvg) (MIT) and [selfh.st/icons](https://selfh.st/icons) (CC BY 4.0, © selfh.st).
Vendors none of those sets carry use their GitHub organisation avatar, stored in
[apps/web/public/brand/](apps/web/public/brand/NOTICE.md); those images are not openly licensed.
