# Roadmap

## Built (v0.1)

- Spec language with units, uncertainty, scenarios, incidents and SLOs; JSON Schema.
- 44 behaviour models (including NoSQL, search, vector databases, query engines, event routers and catalog
  platforms) and 320 named products across 23 categories (AWS, Google Cloud, Azure, SaaS and self-hosted), with a
  provenance-labelled price book of vendor prices.
- Cohort-based fluid simulator + analytic tier + Monte Carlo, validated against queueing theory.
- Review (capacity, reliability, cost, GDPR) with auto-fixes; optimizer with Monte Carlo verification; capacity
  runway; blast radius; sensitivity; GDPR lineage, erasure plan, Art. 30 register.
- Importers: dbt, Terraform state, OpenLineage. Calibration: USL fits, single observations, backtests, FOCUS bills.
- Code generation: Terraform, Compose smoke-test stack, Kafka, k8s, dbt, Airflow, Dagster, alerts, Grafana,
  runbooks, ADR.
- AI architect (Claude), MCP server, CLI, web studio, GitHub Action.
- Self-hosting: servers (~75 plans), placement with CPU contention, OOM kills, disk fill and traffic quotas in the
  simulator; backups with RPO/RTO; ops-labour TCO; 30 review rules; the `selfhost` bundle (Compose per server,
  Caddy/NGINX, restic + systemd, Prometheus alerts, Ansible, cloud-init, Hetzner/DigitalOcean/Linode Terraform).

## Next

1. **Live twin**: Prometheus remote-read / CloudWatch / Snowflake `ACCOUNT_USAGE` connectors that refresh
   calibration continuously and alert when reality drifts from the twin.
2. **More depth where money is**: exact vendor price lists where presets approximate (Confluent egress, MSK
   Serverless partition-hours, Upstash per-command, per-seat licences), read capacity for NoSQL and vector stores,
   Spark shuffle/skew from data profiles, dbt incremental predicates and clustering.
3. **Builder agent**: turn an approved design into a PR in the user's repository (generated modules + glue),
   running `terraform validate/plan`, `tflint`, `checkov` and the Compose smoke test in a sandbox
   (Claude Managed Agents or the Agent SDK) until a rubric passes.
4. **Collaboration**: multiplayer canvas (Yjs), comments, design branches and reviews in the studio.
5. **Migration simulator**: dual-run cost and cut-over risk between two designs over months.
6. **Performance**: port the hot loop to Rust/WASM for 10k-run Monte Carlo in the browser.
7. **Open component spec**: community- and vendor-contributed component models with published benchmarks.
8. **Self-hosting depth**: multi-server replicas (Postgres streaming replication, Redpanda/Kafka across servers,
   Patroni failover) with the failover time in the simulator; a `deploy` command that runs the bundle over SSH;
   live server metrics (node-exporter) to calibrate footprints; GPU throughput models for vLLM/Ollama.
