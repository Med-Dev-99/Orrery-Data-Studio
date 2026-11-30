# Architecture spec reference

A spec is YAML (JSON Schema: `preflight schema`). Every behaviour model and parameter is listed by
`preflight catalog`, every named product by `preflight catalog --products`, and either one in detail by
`preflight catalog <type|product>`.

```yaml
version: 1
name: realtime-fraud               # required
description: …
owner: data-platform
settings:
  currency: EUR                    # display currency; prices are USD list prices
  fx: 0.862                        # USD → currency (default 1/1.16 for EUR, the rate used for EUR-priced providers)
  labourRate: 60                   # USD per hour of ops work (default 0: opsHours not priced)
  region: eu-west-1                # default region for components
  horizon: 1d                      # simulation horizon (auto-extended for daily batch)
  tick: auto                       # or a duration
  seed: 42
  headroom: 80%                    # target max utilisation at peak
  prices: { aws.s3.standard.gb_month: 0.021 }   # override any price key (preflight prices)

components:
  <id>:                            # letters, digits, _ or -
    type: aws.msk                  # a product (aws.msk, confluent.standard, …) or a behaviour model (stream.kafka)
    label: payments topic
    params: { partitions: 32, retention: 3d }
    data: { classification: pii, residency: eu, retention: 400d }   # sources: GDPR lineage
    region: eu-west-1
    az: eu-west-1a                 # pins to one AZ (SPOF), or azs: 3
    host: vps_data                 # runs on that server (a hosting.server component; self-hosted products only)
    resourceIds: [arn:aws:…]       # for cost calibration from FOCUS bills
    notes: free text

flows:
  - a -> b -> c                    # chains
  - a -> b, c                      # fan-out (copies)
  - scorer.errors -> dlq           # ports: out (default), errors, late
  - { from: scorer, to: alerts, fraction: 2%, latency: 5ms, label: risky only }
  - { from: lb, to: svc_a, weight: 3 }   # weights switch a component's outputs to load-balancing

slos:
  fast:     { type: latency, from: app, to: alerts, percentile: p99, threshold: 2s }
  fresh:    { type: freshness, target: dashboard, max: 2h }
  ready:    { type: deadline, target: nightly_job, by: "06:00" }
  loss:     { type: data_loss, max: 0 }            # or "0.01%"
  budget:   { type: cost, budget: 30000 }           # per month, in settings.currency
  up:       { type: availability, target: api, min: 99.9% }
  snappy:   { type: query_latency, target: bi, percentile: p95, threshold: 5s }

scenarios:
  black_friday:
    description: Evening traffic triples for two hours
    horizon: 2d
    traffic:
      profile: diurnal              # constant | diurnal | business_hours | weekly | ramp | replay
      multiplier: 1.2
      spikes: [{ at: "19:30", duration: 2h, factor: 3, ramp: 15m }]
      series: [[0, 1.0], ["6h", 0.4], ["20h", 2.1]]   # replay multipliers
    sources:
      app: { multiplier: 2 }        # per-source overrides
    incidents:
      - { type: outage, target: scorer, at: "20:00", duration: 15m }
      - { type: degradation, target: db, at: 2h, duration: 30m, factor: 0.4 }
      - { type: capacity_cut, target: x, at: 1h, factor: 0.5 }
      - { type: az_outage, az: eu-west-1a, at: 3h, duration: 1h }
      - { type: upstream_delay, target: files, at: "01:00", duration: 3h }
      - { type: poison_messages, target: scorer, at: "14:00", duration: 30m, fraction: 0.2% }
      - { type: schema_drift, target: scorer, at: 5h, fraction: 5% }
      - { type: rate_limit_cut, target: llm, at: 9h, factor: 0.3 }
      - { type: hot_key, target: app, at: 18h, keyShare: 25% }
    growth: 6%                      # monthly, for the capacity runway
    months: 24

layout: { <id>: { x: 0, y: 0 } }   # canvas positions (written by the studio)
```

## Units

| Kind | Examples |
|---|---|
| rate (records or requests per second) | `50k/s`, `3M/h`, `1200/min`, `2k rps` |
| byteRate | `100MB/s`, `2GB/h` |
| size | `1.2KB`, `500MB`, `2GiB` (KB = 1000, KiB = 1024) |
| duration | `250ms`, `30s`, `5m`, `1h30m`, `3d` |
| ratio | `0.2`, `20%` |
| time of day | `"06:00"` |
| instants in scenarios | `"20:30"` (day 1), `"d2 03:00"`, `2h` (offset) |

## Uncertain parameters

```yaml
params:
  throughputPerSlot: { value: 2.5k/s, uncertainty: 30% }        # log-normal around value
  rate: { low: 8k/s, mode: 12k/s, high: 20k/s }                   # triangular
  writeEfficiency: { value: 0.8, calibrated: true }               # measured: never sampled
```

Catalog defaults marked uncertain are sampled automatically in Monte Carlo unless you set the value yourself.

## Products and behaviour models

`type` accepts either a **behaviour model** (44 of them: `stream.kafka`, `storage.nosql`, `warehouse.query_engine`…)
or a **product** (320 of them: `aws.msk`, `confluent.standard`, `warpstream`, `aws.dynamodb`, `pinecone`,
`aws.athena`, `anthropic.claude_haiku_5_5`…). A product is its behaviour model plus:

- default parameters (Confluent Cloud Standard: 2 eCKUs of 25 MB/s; WarpStream: 400 ms produce latency), which you
  can still override in `params`;
- vendor prices: price-book keys remapped to vendor keys (Google Cloud Storage replaces the S3 storage and request
  prices) or parameters taken from the price book (Snowflake Enterprise credit price). Override them with
  `settings.prices` like any other key;
- a pricing note when the vendor's price list cannot be expressed exactly (shown in the studio and by
  `preflight catalog <product>`).

Every type also accepts two universal pricing parameters: `platformFee` (fixed USD per month: subscriptions,
licences, support) and `pricePerGb` (USD per GB received, for services that bill volume). Sources take neither;
batch jobs take only `pricePerGb`; pools only `platformFee`.

## Behaviour kinds

| Kind | Semantics |
|---|---|
| source | Generates records (push), scheduled file drops, or changes waiting in a SaaS. Producer buffer: overflow is data loss. |
| server / sink | FIFO input buffer + parallel servers; backpressure or drop; errors port; autoscaling; timeouts and retries. |
| log | Durable log or table: ingest limit, one cursor per consumer group, retention expiry, storage billing. |
| batch | Scheduled or upstream-triggered job; resources from an orchestrator and/or warehouse; retries; atomic output. |
| pool | Warehouses, query engines and orchestrators, referenced by params (`warehouse:`, `orchestrator:`), never by flows. Catalog and observability platforms are passive pools that only carry cost. |
