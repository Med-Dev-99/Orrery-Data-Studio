# Self-hosting: servers, placement, backups and the deploy bundle

Preflight models designs that run on servers you rent or own (VPS, dedicated, bare metal, a home lab) as well as managed
cloud services, and mixes of both. Servers are components; other components run on them with `host:`.

```yaml
settings:
  labourRate: 60                     # USD per hour of ops work: TCO includes the time self-hosting costs

components:
  vps_data:  { type: hetzner.cloud_ccx, params: { plan: hetzner.ccx23, volumeGb: 200, privateNetwork: saas } }
  app_db:    { type: postgres.self_hosted, host: vps_data, params: { storageGb: 60 } }
  events:    { type: redpanda.self_hosted, host: vps_data, params: { retention: 3d } }
  proxy:     { type: caddy, host: vps_edge }
  offsite:   { type: backblaze.b2 }
  db_backup: { type: pgbackrest, host: vps_data, params: { of: app_db, destination: offsite } }
```

Run `preflight hosting <spec>` for the report, `preflight review` for findings, `preflight simulate` for the dynamics and
`preflight generate <spec> --target selfhost` for the deploy bundle. The studio draws servers as frames: drag a
self-hosted component into a frame to place it, out of the frame to take it off.

## What is modelled

| | |
|---|---|
| **Plans** | ~75 plans across Hetzner Cloud (CX, CAX, CPX, CCX), Hetzner dedicated (AX, GEX GPU), DigitalOcean, Vultr, Akamai/Linode, OVHcloud, Lightsail, EC2, Compute Engine, Azure VMs, Oracle Always Free and own hardware (amortised). Each has vCPU, shared/dedicated cores, memory, disk, included traffic, NIC bandwidth and a monthly price in the price book (`<plan>.month`) with source, date and confidence. `custom` takes your own numbers. |
| **Placement** | A placed component's own compute/storage price is replaced by the server's price; licences and per-GB fees remain. Only self-hosted products can be placed (managed services are rejected with a suggestion). |
| **Footprint** | Every self-hostable product has a profile (`catalog/selfhost.ts`): image, ports, data directory, healthcheck, backup method and its vCPU/memory/disk need derived from its configuration (Postgres instance class, broker count, replicas…). `hostCpu`, `hostMemory`, `hostDisk` override it. |
| **CPU contention** | Residents burn CPU in proportion to the work they want to do. When the sum exceeds the server's available vCPU (cores × 0.85 on shared plans, minus the OS reserve), every resident runs at `available / demand` of its speed: capacity drops and latency rises (noisy neighbours). The analytic tier applies the same factor in a second pass; the simulator recomputes it every tick. |
| **Memory** | Residents hold 75–100% of their memory with load. When the sum exceeds the server's memory, the simulator OOM-kills the largest container, which restarts after its restart time (and replays from its checkpoint). |
| **Disk** | Fixed data (databases) plus retention windows of logs and the growth of append-only stores (ClickHouse, search, object storage). A full disk stops writes in the simulator; the report projects the days until full. |
| **Traffic** | Flows between residents of one server are local; between servers of one provider network they are private (free); everything else, plus responses sent to clients (`responseSize` on proxies) and backup uploads, is outbound traffic billed beyond the plan's quota (`<line>.overage.tb`). |
| **Failures** | An `outage`/`degradation` incident on a server applies to all its residents; `mtbf` adds random server failures to Monte Carlo runs. |
| **Backups** | `ops.backup` jobs (restic, Borg, Kopia, pgBackRest, WAL-G, Litestream, rclone, Velero) protect a component (`of`) to a destination. Data size derives from the protected component; each run copies the changed data at `throughput`; storage is priced at the destination's price. RPO = schedule + run time (or the archive interval with WAL archiving), RTO = rebuild + data size / restore throughput. |
| **Labour** | Every component has `opsHours` per month (self-run products default to an estimate, e.g. Postgres 2 h, ClickHouse 3 h, a server 1 h). With `settings.labourRate` the hours become cost, so managed vs self-hosted comparisons are total cost of ownership. |
| **Availability** | Servers carrying the data path are in series: availability = ∏ server SLA, reported with minutes of downtime per month. |

## Review rules

`host-cpu-contention`, `host-cpu-headroom`, `host-memory-overcommit`, `host-gpu-missing`, `host-disk-full`,
`host-disk-runway`, `host-traffic-overage`, `host-network-saturation`, `host-oversized` (cheapest fitting plan of the
same line), `host-shared-cpu-database`, `host-arm-images`, `host-no-autoscaling` (HPA assumed on Docker Compose),
`host-replicas-colocated`, `no-backup` (with an auto-fix that adds a backup), `backup-not-offsite`,
`backup-same-provider`, `backup-rpo`, `backup-rto`, `backup-untested`, `backup-unencrypted`, `public-datastore`,
`no-reverse-proxy`, `no-monitoring`, `no-uptime-check`, `uptime-on-same-server`, `no-private-admin`,
`labour-not-priced`, `single-server`, `host-unplaced`.

## The `selfhost` bundle

| File | Contents |
|---|---|
| `servers/<server>/compose.yaml` | One Compose project per server: pinned images, CPU/memory limits from the footprint, healthchecks, named volumes, log rotation (30 MB per container), `restart: unless-stopped`. Only proxies publish on all interfaces; anything reached from another server binds to `${PRIVATE_IP}`. Kafka/Redpanda get internal and external listeners. One-shot jobs live in the `jobs` profile. |
| `servers/<server>/Caddyfile` · `nginx/templates/*.template` · `haproxy.cfg` | One proxy process per server with one site per proxy component, routes from the flows, automatic HTTPS (Caddy) or certbot paths (NGINX). Traefik uses container labels. |
| `servers/<server>/backup/*.sh` + `systemd/*.timer` | restic scripts per backup: `pg_dumpall`, `pg_basebackup` + WAL archive shipping (point-in-time recovery), `mysqldump`, `mongodump`, Redis/Valkey `BGSAVE`, ClickHouse `BACKUP … TO File()`, or volume snapshots; retention (`forget --keep-*`), a success metric for Prometheus and an optional healthchecks.io ping. Timers come from the cron schedule. |
| `servers/<monitoring>/monitoring/` | Prometheus scrape config (node-exporter and cAdvisor on every server, over the private network) and alert rules: server down, disk < 15% or full within 3 days, memory, OOM kills, CPU saturation and steal, restart loops, stale backups. Grafana Alloy ships container logs when Loki is in the design. |
| `ansible/` | Inventory, per-server vars and a playbook: upgrades, unattended security updates, SSH hardening, swap, sysctls (Redis, Elasticsearch), Docker with log rotation, UFW (SSH from the VPN only when one exists), host agents (Tailscale, WireGuard, fail2ban, k3s, Coolify, Dokploy…), bind-mount ownership, `.env` rendered from the deploying shell, Compose up, timers enabled. |
| `cloud-init/<server>.yaml` | First boot: deploy user with your key, password login off, firewall on. |
| `terraform/` | Hetzner Cloud (`hcloud`), DigitalOcean and Linode: servers, private network, volumes, provider firewalls with only the public ports, outputs for the inventory. |
| `README.md` | Runbook: what runs where, ports and exposure, deploy steps, secrets, backups with RPO/RTO and restore commands, losing a server, monitoring, upgrades, capacity and plan suggestions. |

The example bundle (`examples/selfhosted-saas.yaml`) is checked with `docker compose config`, `caddy validate`,
`terraform fmt -check` + `terraform validate` (hcloud provider) and `ansible-playbook --syntax-check`.

## Limits

Prices of providers that refuse automated reads (Vultr) or that changed recently are marked low confidence; override
them with `settings.prices`. CPU contention is a fluid share model (no scheduler or cache effects); memory is a
working-set estimate, not a heap simulator. Generated configs are a starting point: domains, secrets and image names
of your own services must be filled in, and the restore procedure must be rehearsed.
