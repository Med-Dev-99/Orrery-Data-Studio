# How Preflight simulates

Preflight has two tiers that share the same component models:

1. **Analytic tier** (`analyze`, milliseconds): steady-state flow balance plus queueing theory. Used live in the
   studio, by the reviewer, the optimizer, the capacity runway and CI diffs.
2. **Simulation tier** (`simulate`, ~100–400 ms per simulated day): a time-stepped fluid simulation with stochastic
   traffic, incidents, autoscaling, failures and batch execution. Monte Carlo runs it many times with sampled
   parameters.

Both are pure TypeScript and run identically in the browser (Web Worker), the CLI and CI.

## Data model: interval cohorts

Records move as **cohorts**: a group of `n` records that arrived uniformly over `[a, a+s]` at the current component
and were born at their source uniformly over `[b0, b1]`. FIFO order is preserved, so delay is linear across a
cohort. Serving a cohort with a fluid server of rate μ that is busy until τ gives the exact per-record delay
`max(0, (start − a) + f·(n/μ − s))` for the record at fraction f; when the server catches up mid-cohort, the cohort is
split at the catch-up point. Consequences:

- Zero artificial delay when capacity is sufficient, at any tick size (records traverse several components in one tick).
- Exact backlog delays when it is not, including time-varying capacity.
- End-to-end latency distributions at the sinks: `exit(f) − birth(f)` plus sub-tick micro delays.

Each cohort also carries the mean and variance of **micro delays**: delays shorter than a tick, added per component.

## Micro layer: stochastic queueing

Per component and tick: G/G/c waiting time via Allen–Cunneen,
`Wq ≈ ErlangC(c, λ/μ₁) / (cμ₁ − λ) × (ca² + cs²)/2`, conditional exponential tail, computed on *jobs* (Lambda batches,
LLM requests) rather than records. Erlang C uses the stable Erlang B recursion (Halfin–Whitt beyond 200k servers).
Added: processing time (mean, cv), batching windows (uniform wait: micro-batch triggers, Firehose buffers,
Iceberg commits, async inserts), and cold starts for new instances. Sums of delays are turned into percentiles by
moment-matched gamma distributions (exact for M/M/1, tested).

## Macro layer: per tick

1. Incidents become per-component effects: capacity factors, latency scale, error fractions, paused sources, hot keys.
2. Autoscalers evaluate (HPA: target utilisation, +max(4, 100%) per 15 s, ready after pod startup, 5-min scale-down
   window; Lambda: scale to demand, +1,000 per 10 s, cold starts; Flink: rescales pause the job).
3. Capacity per component from its model: instances × per-instance throughput × USL `N/(1+σ(N−1)+κN(N−1))`, capped
   by upstream partitions for partitioned consumers, and by the busiest instance for skewed keys (Zipf hot share
   computed with generalised harmonic numbers).
4. **Reverse pass**: each component's acceptance = free buffer + what it can drain given its downstream
   acceptance. Synchronous fan-out means a slow branch backpressures its producer; logs (Kafka, Kinesis, tables)
   decouple producers from consumers.
5. **Forward pass** in topological order: sources generate (Poisson counts around a diurnal/business/weekly profile ×
   spikes × AR(1) log-normal burst noise), servers serve, logs fan out into one FIFO per consumer group and expire
   data older than retention (counted as loss), batch jobs trigger and progress, outputs route by weight or copy.
6. Pools: warehouses scale clusters for queued jobs and query load, share capacity between running jobs (processor
   sharing), compute dashboard query latency, and bill per awake second with auto-suspend tails and 60 s minimums.
7. Costs accrue per tick (hourly, usage, storage, requests, cross-AZ/region transfer) × `costFactor`.

## Batch semantics

Jobs trigger on a schedule (`0 2 * * *`, `@hourly`, `every 15m`) or when all upstream batch jobs have succeeded.
A run snapshots the input that arrived by its trigger time, waits for orchestrator slots and start latency, then
for warehouse concurrency, and progresses at its processor-sharing rate. Random failures happen at a uniform point
of the work and are retried after a delay; deterministic failures (pandas out-of-memory) fail every attempt. Outputs
are written atomically at completion. Deadlines are checked per day; freshness is the age of the newest data at
the target.

## Monthly cost

Simulated cost over the horizon × (730 h / horizon). Horizons extend to whole days so that daily jobs are counted
once per day. Storage uses a "typical month" steady state: retained data capped at half a month of accumulation,
plus `initialSize`. The analytic tier uses the same rule so both tiers agree (tested within 10%).

## Uncertainty

Every catalog parameter can carry an `uncertainty` (coefficient of variation). When a user does not set it
explicitly, Monte Carlo samples it from a log-normal prior around the default. Users can give
`{ value, uncertainty }` or `{ low, mode, high }` (triangular), or mark a value `calibrated: true`. Results report
p10/p50/p90 and Wilson confidence intervals for SLO pass rates.

## Prices

`packages/core/src/catalog/prices.ts`: public list prices (USD, us-east-1 or provider default), each with source,
date and confidence. Override any key per spec (`settings.prices`), convert with `settings.fx`, or calibrate whole
components from a FOCUS export (`preflight calibrate cost`).

Product presets (`catalog/presets.ts`) never change the physics. Each resolved component carries its own price
table (`settings.prices` plus the preset's vendor remaps), and every model reads prices through it, so the same
Kafka model bills MSK broker-hours, Confluent eCKUs or WarpStream agents. The universal `platformFee` and
`pricePerGb` parameters are folded into each model's own cost hooks by `defineType`, so the simulator and the
analytic tier charge them identically (tested).

## New behaviour models

- `storage.nosql` (DynamoDB, Cassandra, Bigtable, Cosmos DB…): capacity from on-demand quotas, provisioned write
  units or nodes, with writes billed in size-rounded units. Every partition has its own ceiling (1,000 WCU for
  DynamoDB), and with key skew the hottest partition throttles long before the table quota (tested).
- `storage.search` (OpenSearch, Elasticsearch, Loki, Datadog Logs…): CPU-bound indexing divided by replicas;
  documents become visible after the refresh interval (a batching window). Nodes, serverless OCUs or per-GB SaaS
  billing.
- `storage.vector` (Pinecone, Qdrant, Milvus, pgvector…): serverless write units (size-rounded by dimensions) or
  node-based HNSW insertion throughput that scales inversely with dimensions; an indexing delay before vectors
  are queryable.
- `warehouse.query_engine` (Athena, Redshift, Trino, Fabric…): per-TiB-scanned, per-unit-hour with auto-pause and
  a 60 s minimum, or always-on clusters, on the same warehouse machinery as Snowflake and BigQuery.
- `ingest.router` (EventBridge, SNS, Event Grid, Vector, Fluent Bit…): managed buses billed per event chunk under
  a quota, or collector fleets billed per replica.
- `governance.catalog` (DataHub, Atlan, Datadog, OneTrust…): passive control-plane services outside the data path
  that contribute cost only.

## Known limitations

- No query-plan modelling: warehouse and Spark work is bytes × complexity / throughput. Calibrate with
  `baseDuration` (dbt run_results) or USL fits.
- Hot partitions reduce a consumer's whole capacity rather than lagging one partition while the others flow.
- Network is a constant per flow (+70 ms cross-region), not a topology.
- Retry storms are modelled for synchronous services with `timeout` + `retries`; asynchronous redelivery
  (SQS visibility timeouts) is approximated by retention and DLQ routing.
- Fractional awake-time billing for sparse dashboard queries is an expectation (Poisson gaps vs auto-suspend).
- Prices drift; confidence labels say how much to trust each one.
