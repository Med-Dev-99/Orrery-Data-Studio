import { stringify } from "yaml";
import {
  analyzeHosting,
  formatDuration,
  formatMoney,
  formatNumber,
  getHostLine,
  getHostPlan,
  num,
  residentResources,
  str,
  type HostingReport,
  type ResolvedComponent,
  type ServerReport,
} from "@preflight/core";
import { block, raw, renderAll, type HclBlock } from "../hcl";
import { header, type GenContext } from "../sizing";

/**
 * Self-hosting bundle: everything needed to run the design on your own servers.
 *
 *   selfhost/servers/<server>/compose.yaml     containers with limits, healthchecks, volumes, log rotation
 *   selfhost/servers/<server>/Caddyfile        reverse proxy sites (or nginx.conf / haproxy.cfg)
 *   selfhost/servers/<server>/backup/*.sh      restic backups with retention and a heartbeat
 *   selfhost/servers/<server>/systemd/*        timers for backups and scheduled jobs
 *   selfhost/servers/<server>/monitoring/*     Prometheus scrape config, alert rules, log shipping
 *   selfhost/ansible/                          hardening, firewall, Docker, host agents, deploy
 *   selfhost/cloud-init/<server>.yaml          first-boot user and SSH hardening
 *   selfhost/terraform/                        servers, private network, volumes, firewalls (Hetzner, DigitalOcean, Linode)
 *   selfhost/README.md                         runbook: placement, ports, deploy, backups/restore, DR, costs
 */
export function selfhost(ctx: GenContext): Record<string, string> {
  const arch = ctx.arch;
  const report = analyzeHosting(arch, { peak: ctx.peak, avg: ctx.avg });
  const files: Record<string, string> = {};
  if (!report.servers.length) {
    files["selfhost/README.md"] = [
      `# Self-hosting ${arch.name}`,
      "",
      "This design has no servers. Add a `hosting.server` product (for example `hetzner.cloud_cx`, `digitalocean.droplet`, `self.homelab`) and place components on it with `host: <server id>`, then generate again.",
      "",
    ].join("\n");
    return files;
  }
  const g = new Gen(ctx, report);
  for (const s of report.servers) Object.assign(files, g.server(s));
  Object.assign(files, g.ansible());
  for (const s of report.servers) files[`selfhost/cloud-init/${slug(s.id)}.yaml`] = g.cloudInit(s);
  Object.assign(files, g.terraform());
  files["selfhost/README.md"] = g.readme(files);
  return files;
}

// ------------------------------------------------------------------ helpers

const slug = (id: string) => id.replace(/_/g, "-").toLowerCase();
const envName = (id: string) => id.replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
const hostVar = (serverId: string) => `HOST_${envName(serverId)}`;

const MONITORING_IMAGES = ["prom/prometheus", "victoriametrics/victoria-metrics"];

/** systemd OnCalendar from the schedule forms Preflight accepts (cron 5-field, @hourly/@daily, "every Nm/h"). */
export function onCalendar(schedule: string): { calendar: string; note?: string } {
  const s = schedule.trim();
  if (!s || s === "@daily") return { calendar: "*-*-* 03:00:00" };
  if (s === "@hourly") return { calendar: "hourly" };
  if (s === "@weekly") return { calendar: "Sun *-*-* 03:00:00" };
  const every = /^every\s+(\d+)\s*(m|min|h)$/i.exec(s);
  if (every) return every[2].toLowerCase() === "h" ? { calendar: `*-*-* 0/${every[1]}:00:00` } : { calendar: `*:0/${every[1]}` };
  const parts = s.split(/\s+/);
  if (parts.length === 5) {
    const [m, h, dom, mon, dow] = parts;
    const fmt = (v: string, pad = 2) => (v === "*" ? "*" : v.startsWith("*/") ? `0/${v.slice(2)}` : v.split(",").map((x) => x.padStart(pad, "0")).join(","));
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dowPart = dow === "*" ? "" : `${dow.split(",").map((d) => days[Number(d) % 7] ?? d).join(",")} `;
    return { calendar: `${dowPart}*-${fmt(mon)}-${fmt(dom)} ${fmt(h)}:${fmt(m)}:00` };
  }
  return { calendar: "*-*-* 03:00:00", note: `could not translate "${s}"; runs daily at 03:00` };
}

interface Restic {
  repo: string;
  env: Record<string, string>;
  note: string;
}

class Gen {
  readonly project: string;
  readonly vpn: ResolvedComponent | undefined;
  readonly monitoring: ResolvedComponent | undefined;
  readonly loki: ResolvedComponent | undefined;
  readonly heartbeat: boolean;
  readonly secrets = new Map<string, Set<string>>();
  /** Host directories the bootstrap must create with a container user's uid (bind mounts). */
  readonly ownedDirs = new Map<string, Array<{ path: string; owner: number }>>();

  constructor(
    readonly ctx: GenContext,
    readonly report: HostingReport,
  ) {
    const arch = ctx.arch;
    this.project = ctx.prefix;
    this.vpn = arch.components.find((c) => c.typeId === "ops.service" && ["vpn", "access"].includes(str(c.params, "role", "")) && c.typeRef !== "cloudflare.access");
    this.monitoring = arch.components.find((c) => c.host && c.profile && MONITORING_IMAGES.some((i) => c.profile!.image.startsWith(i)));
    this.loki = arch.components.find((c) => c.host && c.profile?.image.startsWith("grafana/loki"));
    this.heartbeat = arch.components.some((c) => c.typeRef === "healthchecks");
  }

  get arch() {
    return this.ctx.arch;
  }

  residents(s: ServerReport): ResolvedComponent[] {
    return s.residents.map((r) => this.arch.byId.get(r.id)!);
  }

  secret(server: string, name: string) {
    if (!this.secrets.has(server)) this.secrets.set(server, new Set());
    this.secrets.get(server)!.add(name);
  }

  /** Where `target` is reachable from a container on `from`'s server. */
  address(target: ResolvedComponent, fromServer: string): string {
    const port = isBroker(target) && target.host !== fromServer ? 19092 : target.profile?.ports[0];
    if (target.host === fromServer) return `${slug(target.id)}${port ? `:${port}` : ""}`;
    if (target.host) return `\${${hostVar(target.host)}}${port ? `:${port}` : ""}`;
    return `\${${envName(target.id)}_ADDR}`;
  }

  /** Containers reached from other servers bind on the private address only. */
  reachedRemotely(c: ResolvedComponent): boolean {
    const fromFlows = this.arch.flows.filter((f) => f.to === c.id).some((f) => {
      const src = this.arch.byId.get(f.from)!;
      return src.host && src.host !== c.host;
    });
    const byBackup = this.arch.components.some((b) => b.typeId === "ops.backup" && str(b.params, "destination", "") === c.id && b.host !== c.host);
    return fromFlows || byBackup;
  }

  // ---------------------------------------------------------------- per server
  server(s: ServerReport): Record<string, string> {
    const dir = `selfhost/servers/${slug(s.id)}`;
    const files: Record<string, string> = {};
    const residents = this.residents(s);
    const services: Record<string, unknown> = {};
    const volumes: Record<string, unknown> = {};
    const proxies = residents.filter((c) => c.typeId === "network.proxy" && c.profile);
    const caddies = proxies.filter((c) => c.profile!.image.startsWith("caddy"));
    const nginxes = proxies.filter((c) => c.profile!.image.startsWith("nginx"));
    const haproxies = proxies.filter((c) => c.profile!.image.startsWith("haproxy"));
    const traefik = proxies.find((c) => c.profile!.image.startsWith("traefik"));
    const merged = new Set<string>([...caddies, ...nginxes, ...haproxies].slice(1).map((c) => c.id));
    const backups = residents.filter((c) => c.typeId === "ops.backup");
    const clickhouses = residents.filter((c) => c.profile?.backup === "clickhouse");
    const logging = { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } };
    // Proxy configs first: their environment placeholders become the proxy container's environment.
    const proxyEnv = new Map<string, string[]>();
    const varsIn = (text: string, re: RegExp) => [...new Set([...text.matchAll(re)].map((x) => x[1]))];
    if (caddies.length) {
      const cf = this.caddyfile(s, caddies);
      files[`${dir}/Caddyfile`] = cf;
      proxyEnv.set(caddies[0].id, varsIn(cf, /\{\$([A-Z0-9_]+)\}/g));
    }
    if (nginxes.length) {
      const nc = this.nginxConf(s, nginxes);
      files[`${dir}/nginx/templates/default.conf.template`] = nc;
      proxyEnv.set(nginxes[0].id, varsIn(nc, /\$\{([A-Z0-9_]+)\}/g));
    }
    if (haproxies.length) {
      const hc = this.haproxyCfg(s, haproxies);
      files[`${dir}/haproxy.cfg`] = hc;
      proxyEnv.set(haproxies[0].id, varsIn(hc, /\$\{([A-Z0-9_]+)\}/g));
    }

    for (const c of residents) {
      const p = c.profile;
      if (!p || p.hostAgent || c.typeId === "ops.backup" || merged.has(c.id)) continue;
      const name = slug(c.id);
      const res = residentResources(c);
      const svc: Record<string, unknown> = {};
      const image = p.image.includes("OWNER/APP") ? p.image.replace("OWNER/APP", `\${IMAGE_OWNER}/${name}`) : p.image.replace("OWNER", "${IMAGE_OWNER}");
      svc.image = image;
      svc.restart = p.oneshot ? "no" : "unless-stopped";
      if (p.oneshot) svc.profiles = ["jobs"];
      if (p.command && !isBroker(c)) svc.command = p.command;
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(p.env ?? {})) {
        env[k] = v;
        for (const m of v.matchAll(/\$\{([A-Z0-9_]+)\}/g)) if (!m[1].startsWith("HOST_")) this.secret(s.id, m[1]);
      }
      // Addresses of the components it talks to: pushes go downstream; consumers pull from the log they read.
      if (c.type.kind !== "log") {
        for (const f of this.arch.flows.filter((x) => x.from === c.id)) {
          const d = this.arch.byId.get(f.to)!;
          env[`${envName(d.id)}_ADDR`] = this.address(d, s.id);
          if (!d.host) this.secret(s.id, `${envName(d.id)}_ADDR`);
        }
      }
      for (const f of this.arch.flows.filter((x) => x.to === c.id)) {
        const u = this.arch.byId.get(f.from)!;
        if (u.type.kind !== "log" || !u.profile) continue;
        env[`${envName(u.id)}_ADDR`] = this.address(u, s.id);
        if (!u.host) this.secret(s.id, `${envName(u.id)}_ADDR`);
      }
      Object.assign(svc, brokerConfig(c, name, s.id === c.host ? this.reachedRemotely(c) : false, env));
      for (const v of proxyEnv.get(c.id) ?? []) env[v] = `\${${v}}`;
      if (Object.keys(env).length) svc.environment = env;
      const ports: string[] = [];
      if (c === caddies[0] || c === nginxes[0] || c === haproxies[0] || c === traefik || p.public) {
        for (const port of p.ports) ports.push(`${port}:${port}`);
        if (caddies[0] === c) ports.push("443:443/udp");
      } else if (this.reachedRemotely(c)) {
        if (isBroker(c)) for (const port of [19092]) ports.push(`\${PRIVATE_IP}:${port}:${port}`);
        const reps = c.typeId === "compute.k8s_service" ? Math.max(1, Math.round(num(c.params, "replicas", 1))) : 1;
        for (const port of isBroker(c) ? [] : p.ports) ports.push(reps > 1 ? `\${PRIVATE_IP}:${port}-${port + reps - 1}:${port}` : `\${PRIVATE_IP}:${port}:${port}`);
      }
      if (ports.length) svc.ports = [...new Set(ports)];
      const mounts: string[] = [];
      if (p.dataDir) {
        volumes[`${name}-data`] = {};
        mounts.push(`${name}-data:${p.dataDir}`);
      }
      if (c === caddies[0]) {
        mounts.push("./Caddyfile:/etc/caddy/Caddyfile:ro");
        volumes["caddy-config"] = {};
        mounts.push("caddy-config:/config");
      }
      if (c === nginxes[0]) mounts.push("./nginx/templates:/etc/nginx/templates:ro", "/etc/letsencrypt:/etc/letsencrypt:ro", "/var/www/certbot:/var/www/certbot:ro");
      if (c === haproxies[0]) mounts.push("./haproxy.cfg:/usr/local/etc/haproxy/haproxy.cfg:ro");
      if (c === traefik) mounts.push("/var/run/docker.sock:/var/run/docker.sock:ro");
      if (clickhouses.includes(c)) {
        const dirPath = `/srv/${this.project}/${name}-backups`;
        this.own(s.id, dirPath, 101);
        mounts.push(`${dirPath}:/backups`, "./clickhouse/backups.xml:/etc/clickhouse-server/config.d/backups.xml:ro");
        svc.ulimits = { nofile: { soft: 262144, hard: 262144 } };
      }
      if (MONITORING_IMAGES.some((i) => p.image.startsWith(i)) && c.typeId !== "governance.catalog") {
        mounts.push("./monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro", "./monitoring/alerts.yml:/etc/prometheus/alerts.yml:ro");
      }
      if (c.typeId === "storage.postgres" && this.walArchived(c)) {
        const dirPath = `/srv/${this.project}/${name}-wal`;
        this.own(s.id, dirPath, p.image.includes("alpine") ? 70 : 999);
        mounts.push(`${dirPath}:/wal-archive`);
        svc.command = ["postgres", "-c", "wal_level=replica", "-c", "archive_mode=on", "-c", "archive_timeout=60", "-c", "archive_command=test ! -f /wal-archive/%f && cp %p /wal-archive/%f"];
      }
      if (mounts.length) svc.volumes = mounts;
      if (p.healthcheck) svc.healthcheck = { test: ["CMD-SHELL", p.healthcheck], interval: "15s", timeout: "5s", retries: 5, start_period: "30s" };
      const replicas = c.typeId === "compute.k8s_service" ? Math.max(1, Math.round(num(c.params, "replicas", 1))) : 1;
      const per = replicas > 1 ? 1 / replicas : 1;
      svc.deploy = {
        ...(replicas > 1 ? { replicas } : {}),
        resources: { limits: { cpus: String(Number((res.cpu * per).toFixed(2)) || 0.1), memory: `${Math.max(64, Math.round(res.memGb * per * 1024))}M` } },
      };
      if (traefik && c !== traefik && this.arch.flows.some((f) => f.from === traefik.id && f.to === c.id)) {
        const domainVar = `${envName(c.id)}_DOMAIN`;
        this.secret(s.id, domainVar);
        svc.labels = {
          "traefik.enable": "true",
          [`traefik.http.routers.${name}.rule`]: `Host(\`\${${domainVar}}\`)`,
          [`traefik.http.routers.${name}.entrypoints`]: "websecure",
          [`traefik.http.routers.${name}.tls.certresolver`]: "le",
          ...(p.ports[0] ? { [`traefik.http.services.${name}.loadbalancer.server.port`]: String(p.ports[0]) } : {}),
        };
      }
      svc.logging = logging;
      services[name] = svc;
    }

    // Exporters and log shipping on every server when the design has monitoring / Loki.
    if (this.monitoring) {
      services["node-exporter"] = {
        image: "prom/node-exporter:v1.9.1",
        restart: "unless-stopped",
        command: ["--path.rootfs=/host", "--collector.textfile.directory=/textfile"],
        pid: "host",
        volumes: ["/:/host:ro,rslave", "/var/lib/node_exporter/textfile:/textfile:ro"],
        ...(this.monitoring.host === s.id ? {} : { ports: ["${PRIVATE_IP}:9100:9100"] }),
        logging,
      };
      services["cadvisor"] = {
        image: "gcr.io/cadvisor/cadvisor:v0.52.1",
        restart: "unless-stopped",
        command: ["--port=9338", "--docker_only=true", "--housekeeping_interval=30s"],
        volumes: ["/:/rootfs:ro", "/var/run:/var/run:ro", "/sys:/sys:ro", "/var/lib/docker/:/var/lib/docker:ro"],
        ...(this.monitoring.host === s.id ? {} : { ports: ["${PRIVATE_IP}:9338:9338"] }),
        logging,
      };
      if (this.monitoring.host === s.id) {
        files[`${dir}/monitoring/prometheus.yml.j2`] = this.prometheusConfig(s.id);
        files[`${dir}/monitoring/alerts.yml`] = this.alertRules();
      }
    }
    if (this.loki) {
      services["alloy"] = {
        image: "grafana/alloy:v1.9.1",
        restart: "unless-stopped",
        command: ["run", "/etc/alloy/config.alloy", "--storage.path=/var/lib/alloy/data"],
        volumes: ["./monitoring/config.alloy:/etc/alloy/config.alloy:ro", "/var/run/docker.sock:/var/run/docker.sock:ro"],
        environment: { LOKI_URL: `http://${this.loki.host === s.id ? slug(this.loki.id) : `\${${hostVar(this.loki.host!)}}`}:3100/loki/api/v1/push` },
        logging,
      };
      files[`${dir}/monitoring/config.alloy`] = ALLOY_CONFIG;
    }

    // Backups.
    for (const b of backups) {
      Object.assign(files, this.backupFiles(s, b, dir));
    }
    // Scheduled one-shot jobs (dbt, Python, Spark on the server).
    for (const c of residents) {
      if (!c.profile?.oneshot || c.typeId === "ops.backup" || c.profile.hostAgent) continue;
      const sched = str(c.params, "schedule", "");
      const cal = onCalendar(sched);
      files[`${dir}/systemd/${slug(c.id)}.service`] = unit(`Run ${c.label}`, `/usr/bin/docker compose -f /opt/${this.project}/compose.yaml --profile jobs run --rm ${slug(c.id)}`);
      files[`${dir}/systemd/${slug(c.id)}.timer`] = timer(`${c.label} schedule${sched ? ` (${sched})` : ""}`, cal.calendar, cal.note);
    }
    if (clickhouses.length) files[`${dir}/clickhouse/backups.xml`] = CLICKHOUSE_BACKUPS_XML;


    const doc: Record<string, unknown> = { name: this.project, services };
    if (Object.keys(volumes).length) doc.volumes = volumes;
    files[`${dir}/compose.yaml`] = `${header(this.ctx, `Docker Compose for server ${s.label}`)}\n# ${s.planTitle}: ${s.vcpu} vCPU, ${s.memGb} GB RAM, ${s.diskGb} GB disk. Limits come from each component's footprint.\n${stringify(doc, { lineWidth: 160, aliasDuplicateObjects: false })}`;

    // Environment template.
    const env = [
      `# Secrets and addresses for ${s.label}. Copy to .env (ansible templates it from your vault).`,
      `IMAGE_OWNER=your-org`,
      `PRIVATE_IP=  # this server's private network address (terraform output)`,
      ...this.report.servers.filter((o) => o.id !== s.id).map((o) => `${hostVar(o.id)}=  # private IP of ${o.label}`),
      ...[...(this.secrets.get(s.id) ?? [])].sort().map((k) => `${k}=`),
      "",
    ];
    files[`${dir}/.env.example`] = env.join("\n");
    const secrets = [...(this.secrets.get(s.id) ?? [])].sort();
    files[`${dir}/.env.j2`] = [
      `# Rendered by ansible: addresses from the inventory, secrets from the deploying shell's environment (or your vault).`,
      `IMAGE_OWNER={{ lookup('env', 'IMAGE_OWNER') | default('your-org', true) }}`,
      "PRIVATE_IP={{ private_ip }}",
      ...this.report.servers.filter((o) => o.id !== s.id).map((o) => `${hostVar(o.id)}={{ hostvars['${slug(o.id)}'].private_ip }}`),
      ...secrets.map((k) => `${k}={{ lookup('env', '${k}') }}`),
      "",
    ].join("\n");
    return files;
  }

  own(server: string, path: string, owner: number) {
    const list = this.ownedDirs.get(server) ?? [];
    if (!list.some((d) => d.path === path)) list.push({ path, owner });
    this.ownedDirs.set(server, list);
  }

  walArchived(c: ResolvedComponent): boolean {
    return this.arch.components.some((b) => b.typeId === "ops.backup" && str(b.params, "of", "") === c.id && b.params.walArchiving === true);
  }

  caddyfile(s: ServerReport, caddies: ResolvedComponent[]): string {
    const L = [`# Caddy for ${s.label}: automatic HTTPS (Let's Encrypt) for every site below.`, `# Set the *_DOMAIN variables in .env and point DNS (A/AAAA) at this server.`, "{", "\temail {$ACME_EMAIL}", "}", ""];
    this.secret(s.id, "ACME_EMAIL");
    for (const c of caddies) {
      const domain = `${envName(c.id)}_DOMAIN`;
      this.secret(s.id, domain);
      const routes = this.arch.flows.filter((f) => f.from === c.id && f.port === "out");
      L.push(`# ${c.label}`, `{$${domain}} {`, "\tencode zstd gzip", "\theader -Server");
      const rl = num(c.params, "rateLimit", 0);
      if (rl > 0) L.push(`\t# rate limit ${Math.round(rl)} req/s: needs the caddy-ratelimit plugin (xcaddy build --with github.com/mholt/caddy-ratelimit)`);
      if (routes.length <= 1) {
        const t = routes[0] ? this.arch.byId.get(routes[0].to)! : undefined;
        L.push(t ? `\treverse_proxy ${this.upstream(t, s.id)}` : "\trespond \"ok\" 200");
      } else {
        // The first route is the default; others get a path prefix you should adjust to your URLs.
        const [first, ...rest] = [...routes].sort((a, b) => b.weight - a.weight);
        for (const f of rest) {
          const t = this.arch.byId.get(f.to)!;
          L.push(`\thandle /${slug(t.id)}/* {`, `\t\treverse_proxy ${this.upstream(t, s.id)}`, "\t}");
        }
        L.push("\thandle {", `\t\treverse_proxy ${this.upstream(this.arch.byId.get(first.to)!, s.id)}`, "\t}");
      }
      L.push("}", "");
    }
    return L.join("\n");
  }

  /** Upstream for a Caddy site: Docker DNS on the same server (replicas are load-balanced), env placeholders otherwise. */
  upstream(t: ResolvedComponent, fromServer: string): string {
    return this.address(t, fromServer).replace(/\$\{([A-Z0-9_]+)\}/g, "{$$$1}");
  }

  nginxConf(s: ServerReport, nginxes: ResolvedComponent[]): string {
    // conf.d template: the official image runs envsubst on /etc/nginx/templates/*.template at start
    // (only variables defined in its environment are replaced, so $host & co. stay intact).
    const L = [`# NGINX sites for ${s.label}. Certificates: certbot on the host (webroot /var/www/certbot) writes /etc/letsencrypt.`, "server_tokens off;", "client_max_body_size 20m;", "gzip on;", ""];
    for (const c of nginxes) {
      const routes = this.arch.flows.filter((f) => f.from === c.id && f.port === "out");
      const domain = `${envName(c.id)}_DOMAIN`;
      this.secret(s.id, domain);
      for (const f of routes) {
        const t = this.arch.byId.get(f.to)!;
        L.push(`upstream ${tf(t.id)} {`, `  server ${this.address(t, s.id)};`, "  keepalive 32;", "}");
      }
      L.push("server {", "  listen 80;", `  server_name \${${domain}};`, "  location /.well-known/acme-challenge/ { root /var/www/certbot; }", "  location / { return 301 https://$host$request_uri; }", "}");
      L.push("server {", "  listen 443 ssl;", "  http2 on;", `  server_name \${${domain}};`, `  ssl_certificate /etc/letsencrypt/live/\${${domain}}/fullchain.pem;`, `  ssl_certificate_key /etc/letsencrypt/live/\${${domain}}/privkey.pem;`);
      [...routes].sort((a, b) => b.weight - a.weight).forEach((f, k) => {
        const t = this.arch.byId.get(f.to)!;
        L.push(`  location ${k === 0 ? "/" : `/${slug(t.id)}/`} {`, `    proxy_pass http://${tf(t.id)};`, "    proxy_http_version 1.1;", '    proxy_set_header Connection "";', "    proxy_set_header Host $host;", "    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;", "    proxy_set_header X-Forwarded-Proto $scheme;", "  }");
      });
      L.push("}", "");
    }
    return L.join("\n");
  }

  haproxyCfg(s: ServerReport, haps: ResolvedComponent[]): string {
    const L = [`# HAProxy for ${s.label}. Put the combined certificate (fullchain + key) in /etc/haproxy/certs.`, "global", "  maxconn 50000", "defaults", "  mode http", "  timeout connect 5s", "  timeout client 30s", "  timeout server 30s", "frontend public", "  bind :80", "  bind :443 ssl crt /etc/haproxy/certs/", "  http-request redirect scheme https unless { ssl_fc }"];
    const backends: string[] = [];
    for (const c of haps) {
      for (const f of this.arch.flows.filter((x) => x.from === c.id && x.port === "out")) {
        const t = this.arch.byId.get(f.to)!;
        L.push(`  use_backend ${slug(t.id)} if { path_beg /${slug(t.id)} }`);
        backends.push(`backend ${slug(t.id)}`, "  balance leastconn", "  option httpchk GET /health", `  server ${slug(t.id)} "${this.address(t, s.id)}" check`);
      }
      const first = this.arch.flows.find((x) => x.from === c.id && x.port === "out");
      if (first) L.push(`  default_backend ${slug(first.to)}`);
    }
    return [...L, ...backends, ""].join("\n");
  }

  // ---------------------------------------------------------------- backups
  restic(s: ServerReport, b: ResolvedComponent): Restic {
    const dest = this.arch.byId.get(str(b.params, "destination", ""));
    const path = `${this.project}/${slug(s.id)}/${slug(b.id)}`;
    const ref = dest?.typeRef ?? "";
    const env: Record<string, string> = { RESTIC_PASSWORD: "" };
    if (dest?.type.model.host) return { repo: `sftp:backup@\${${hostVar(dest.id)}}:/srv/backups/${path}`, env, note: `SFTP to ${dest.label} (another of your servers)` };
    if (dest?.host) {
      const port = dest.profile?.ports[0] ?? 9000;
      return { repo: `s3:http://\${${hostVar(dest.host)}}:${port}/backups/${path}`, env: { ...env, AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }, note: `S3 API of ${dest.label} on ${dest.host}` };
    }
    switch (ref) {
      case "backblaze.b2":
        return { repo: `b2:\${B2_BUCKET}:${path}`, env: { ...env, B2_BUCKET: "", B2_ACCOUNT_ID: "", B2_ACCOUNT_KEY: "" }, note: "Backblaze B2" };
      case "cloudflare.r2":
        return { repo: `s3:https://\${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/\${R2_BUCKET}/${path}`, env: { ...env, R2_ACCOUNT_ID: "", R2_BUCKET: "", AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }, note: "Cloudflare R2" };
      case "wasabi":
        return { repo: `s3:https://s3.wasabisys.com/\${WASABI_BUCKET}/${path}`, env: { ...env, WASABI_BUCKET: "", AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }, note: "Wasabi" };
      case "hetzner.storage_box":
        return { repo: `sftp://\${STORAGEBOX_USER}@\${STORAGEBOX_USER}.your-storagebox.de:23/${path}`, env: { ...env, STORAGEBOX_USER: "" }, note: "Hetzner Storage Box over SFTP (port 23, key in /root/.ssh)" };
      case "hetzner.object_storage":
        return { repo: `s3:https://\${HOS_LOCATION}.your-objectstorage.com/\${HOS_BUCKET}/${path}`, env: { ...env, HOS_LOCATION: "fsn1", HOS_BUCKET: "", AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }, note: "Hetzner Object Storage" };
      case "digitalocean.spaces":
        return { repo: `s3:https://\${SPACES_REGION}.digitaloceanspaces.com/\${SPACES_BUCKET}/${path}`, env: { ...env, SPACES_REGION: "fra1", SPACES_BUCKET: "", AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }, note: "DigitalOcean Spaces" };
      case "aws.s3":
        return { repo: `s3:s3.amazonaws.com/\${S3_BUCKET}/${path}`, env: { ...env, S3_BUCKET: "", AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }, note: "Amazon S3" };
      case "gcp.gcs":
        return { repo: `gs:\${GCS_BUCKET}:/${path}`, env: { ...env, GCS_BUCKET: "", GOOGLE_PROJECT_ID: "", GOOGLE_APPLICATION_CREDENTIALS: "/etc/preflight/gcs.json" }, note: "Google Cloud Storage" };
      default:
        return { repo: `\${RESTIC_REPOSITORY}`, env: { ...env, RESTIC_REPOSITORY: "" }, note: dest ? `${dest.label} (set RESTIC_REPOSITORY)` : "offsite repository (set RESTIC_REPOSITORY)" };
    }
  }

  backupFiles(s: ServerReport, b: ResolvedComponent, dir: string): Record<string, string> {
    const files: Record<string, string> = {};
    const of = this.arch.byId.get(str(b.params, "of", ""));
    const r = this.restic(s, b);
    const name = slug(b.id);
    const keep = `--keep-daily ${num(b.params, "keepDaily", 7)} --keep-weekly ${num(b.params, "keepWeekly", 4)} --keep-monthly ${num(b.params, "keepMonthly", 6)}`;
    const tag = `--tag ${name} --host ${slug(s.id)}`;
    const vol = (c: ResolvedComponent, suffix = "data") => `/var/lib/docker/volumes/${this.project}_${slug(c.id)}-${suffix}/_data`;
    const svc = of ? slug(of.id) : "";
    const compose = `docker compose -f /opt/${this.project}/compose.yaml`;
    let body: string[];
    const method = of?.profile?.backup ?? (of?.type.model.host ? "server" : "volume");
    const physical = str(b.params, "method", "logical") === "physical";
    if (!of) body = ["echo 'backup has no target (params.of)'; exit 1"];
    else if (of.type.model.host) body = [`restic backup ${tag} /var/lib/docker/volumes /opt/${this.project} --exclude-caches`];
    else if (method === "pg_dump" && physical) {
      body = [
        "# Base backup + archived WAL = point-in-time recovery (RPO ≈ archive_timeout).",
        `${compose} exec -T ${svc} pg_basebackup -U "\${PGUSER:-app}" -D - -Ft -X none -z | restic backup ${tag} --stdin --stdin-filename ${svc}-base.tar.gz`,
        `restic backup ${tag} --tag wal /srv/${this.project}/${svc}-wal`,
      ];
      files[`${dir}/systemd/${name}-wal.service`] = unit(`Ship archived WAL of ${of.label}`, `/opt/${this.project}/backup/${name}-wal.sh`, "/etc/preflight/backup.env");
      files[`${dir}/systemd/${name}-wal.timer`] = timer(`Ship WAL every ${formatDuration(Math.max(60, num(b.params, "archiveInterval", 60)))}`, `*:0/${Math.max(1, Math.round(num(b.params, "archiveInterval", 60) / 60))}`);
      files[`${dir}/backup/${name}-wal.sh`] = script(`WAL shipping for ${of.label}`, r, [`restic backup ${tag} --tag wal /srv/${this.project}/${svc}-wal --quiet`, `find /srv/${this.project}/${svc}-wal -type f -mmin +1440 -delete`]);
    } else if (method === "pg_dump") body = [`${compose} exec -T ${svc} pg_dumpall -U "\${PGUSER:-app}" | restic backup ${tag} --stdin --stdin-filename ${svc}.sql`];
    else if (method === "mysqldump") body = [`${compose} exec -T ${svc} sh -c 'exec mysqldump --all-databases --single-transaction --routines -uroot -p"$MYSQL_ROOT_PASSWORD"' | restic backup ${tag} --stdin --stdin-filename ${svc}.sql`];
    else if (method === "mongodump") body = [`${compose} exec -T ${svc} mongodump --archive --gzip | restic backup ${tag} --stdin --stdin-filename ${svc}.archive.gz`];
    else if (method === "redis") body = [`${compose} exec -T ${svc} sh -c 'valkey-cli BGSAVE 2>/dev/null || redis-cli BGSAVE'`, "sleep 10", `restic backup ${tag} ${vol(of)}`];
    else if (method === "clickhouse") {
      body = [
        'NAME="$(date -u +%Y%m%dT%H%M%S)"',
        `${compose} exec -T ${svc} clickhouse-client --query "BACKUP ALL EXCEPT DATABASES system, INFORMATION_SCHEMA, information_schema TO File('/backups/$NAME')"`,
        `restic backup ${tag} /srv/${this.project}/${svc}-backups/$NAME`,
        `rm -rf /srv/${this.project}/${svc}-backups/$NAME`,
      ];
    } else body = [`restic backup ${tag} ${vol(of)}`];
    body.push(`restic forget ${tag.split(" --host")[0]} ${keep} --prune`);
    if (b.params.restoreTested !== true) body.push("# Test a restore monthly: restic restore latest --target /tmp/restore-test && compare");
    files[`${dir}/backup/${name}.sh`] = script(`${b.label}${of ? ` of ${of.label}` : ""} → ${r.note}`, r, body, this.heartbeat ? `HEALTHCHECK_URL_${envName(b.id)}` : undefined, name);
    const sched = str(b.params, "schedule", "0 3 * * *");
    const cal = onCalendar(sched);
    files[`${dir}/systemd/${name}.service`] = unit(`${b.label}`, `/opt/${this.project}/backup/${name}.sh`, "/etc/preflight/backup.env");
    files[`${dir}/systemd/${name}.timer`] = timer(`${b.label} (${sched})`, cal.calendar, cal.note);
    for (const k of Object.keys(r.env)) this.secret(s.id, k);
    if (this.heartbeat) this.secret(s.id, `HEALTHCHECK_URL_${envName(b.id)}`);
    return files;
  }

  // ---------------------------------------------------------------- monitoring
  prometheusConfig(local: string): string {
    const targets = (port: number, svc: string) =>
      this.report.servers.map((s) => ({ targets: [s.id === local ? `${svc}:${port}` : `{{ hostvars['${slug(s.id)}'].private_ip }}:${port}`], labels: { server: s.id, plan: s.plan } }));
    const doc = {
      global: { scrape_interval: "30s", evaluation_interval: "30s" },
      rule_files: ["/etc/prometheus/alerts.yml"],
      scrape_configs: [
        { job_name: "node", static_configs: targets(9100, "node-exporter") },
        { job_name: "cadvisor", static_configs: targets(9338, "cadvisor") },
      ],
    };
    return `${header(this.ctx, "Prometheus scrape config (Jinja: ansible renders it to prometheus.yml)")}\n${stringify(doc)}`;
  }

  alertRules(): string {
    const rules: Array<Record<string, unknown>> = [
      { alert: "ServerDown", expr: 'up{job="node"} == 0', for: "2m", labels: { severity: "critical" }, annotations: { summary: "{{ $labels.server }} is unreachable" } },
      { alert: "DiskAlmostFull", expr: '(node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes) < 0.15', for: "10m", labels: { severity: "warning" }, annotations: { summary: "{{ $labels.server }} {{ $labels.mountpoint }} has < 15% free" } },
      { alert: "DiskFullIn3Days", expr: 'predict_linear(node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"}[6h], 3 * 86400) < 0', for: "30m", labels: { severity: "warning" }, annotations: { summary: "{{ $labels.server }} disk fills within 3 days at the current rate" } },
      { alert: "MemoryPressure", expr: "(node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) < 0.1", for: "5m", labels: { severity: "warning" }, annotations: { summary: "{{ $labels.server }} has < 10% memory available" } },
      { alert: "OOMKill", expr: "increase(node_vmstat_oom_kill[10m]) > 0", labels: { severity: "critical" }, annotations: { summary: "The kernel killed a process on {{ $labels.server }} (out of memory)" } },
      { alert: "CPUSaturated", expr: '1 - avg by (server) (rate(node_cpu_seconds_total{mode="idle"}[5m])) > 0.85', for: "15m", labels: { severity: "warning" }, annotations: { summary: "{{ $labels.server }} CPU above 85% for 15 minutes" } },
      { alert: "CPUSteal", expr: 'avg by (server) (rate(node_cpu_seconds_total{mode="steal"}[5m])) > 0.1', for: "15m", labels: { severity: "warning" }, annotations: { summary: "{{ $labels.server }} loses > 10% CPU to noisy neighbours (steal)" } },
      { alert: "ContainerRestarting", expr: 'increase(container_start_time_seconds{name!=""}[15m]) > 2', labels: { severity: "warning" }, annotations: { summary: "Container {{ $labels.name }} restarted repeatedly" } },
    ];
    for (const b of this.arch.components.filter((c) => c.typeId === "ops.backup")) {
      const every = Math.max(3600, (onCalendar(str(b.params, "schedule", "0 3 * * *")).calendar.includes("0/") ? 3600 : 86400));
      rules.push({ alert: `BackupStale_${envName(b.id)}`, expr: `time() - preflight_backup_last_success_timestamp{job_name="${slug(b.id)}"} > ${Math.round(every * 1.5)}`, labels: { severity: "critical" }, annotations: { summary: `${b.label} has not succeeded for 1.5 periods` } });
    }
    return `${header(this.ctx, "Prometheus alert rules")}\n${stringify({ groups: [{ name: "servers", rules }] })}`;
  }

  // ---------------------------------------------------------------- ansible
  ansible(): Record<string, string> {
    const hosts: Record<string, unknown> = {};
    for (const s of this.report.servers) {
      hosts[slug(s.id)] = { ansible_host: `{{ lookup('env', '${hostVar(s.id)}_PUBLIC') | default('${slug(s.id)}.example.com', true) }}`, private_ip: `{{ lookup('env', '${hostVar(s.id)}') }}`, preflight_server: s.id };
    }
    const inventory = { all: { vars: { ansible_user: "deploy", project: this.project, project_dir: `/opt/${this.project}` }, hosts } };
    const tasks: Array<Record<string, unknown>> = [
      { name: "Upgrade packages", "ansible.builtin.apt": { update_cache: true, upgrade: "safe" } },
      { name: "Base packages", "ansible.builtin.apt": { name: ["ca-certificates", "curl", "ufw", "unattended-upgrades", "restic", "jq", "chrony"], state: "present" } },
      { name: "Automatic security updates", "ansible.builtin.copy": { dest: "/etc/apt/apt.conf.d/20auto-upgrades", content: 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' } },
      { name: "Harden SSH", "ansible.builtin.copy": { dest: "/etc/ssh/sshd_config.d/10-preflight.conf", content: "PasswordAuthentication no\nPermitRootLogin prohibit-password\nKbdInteractiveAuthentication no\nMaxAuthTries 3\n" }, notify: "restart ssh" },
      { name: "Swap file (OOM cushion)", "ansible.builtin.shell": "fallocate -l {{ swap_gb }}G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab", args: { creates: "/swapfile" }, when: "swap_gb | int > 0" },
      { name: "Kernel settings for databases", "ansible.posix.sysctl": { name: "{{ item.key }}", value: "{{ item.value }}", sysctl_file: "/etc/sysctl.d/90-preflight.conf" }, loop: "{{ sysctls | dict2items }}" },
      { name: "Install Docker", "ansible.builtin.shell": "curl -fsSL https://get.docker.com | sh", args: { creates: "/usr/bin/docker" } },
      { name: "Docker daemon defaults (log rotation, live restore)", "ansible.builtin.copy": { dest: "/etc/docker/daemon.json", content: '{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" }, "live-restore": true }\n' }, notify: "restart docker" },
      { name: "Firewall: deny incoming by default", "community.general.ufw": { state: "enabled", policy: "deny", direction: "incoming" } },
      { name: "Firewall: SSH", "community.general.ufw": { rule: "allow", port: "22", proto: "tcp", src: "{{ ssh_from }}" } },
      { name: "Firewall: public ports", "community.general.ufw": { rule: "allow", port: "{{ item }}", proto: "tcp" }, loop: "{{ public_ports }}" },
      { name: "Firewall: private network", "community.general.ufw": { rule: "allow", src: "{{ private_cidr }}" } },
      { name: "Node exporter textfile directory (backup metrics)", "ansible.builtin.file": { path: "/var/lib/node_exporter/textfile", state: "directory", mode: "0755" } },
      { name: "Host agents", "ansible.builtin.shell": "{{ item.install }}", args: { creates: "{{ item.creates }}" }, loop: "{{ host_agents }}" },
      { name: "Project directory", "ansible.builtin.file": { path: "{{ project_dir }}", state: "directory", mode: "0750" } },
      { name: "Bind-mounted data directories", "ansible.builtin.file": { path: "{{ item.path }}", state: "directory", owner: "{{ item.owner }}", group: "{{ item.owner }}", mode: "0750" }, loop: "{{ owned_dirs }}" },
      { name: "Copy server bundle", "ansible.posix.synchronize": { src: "{{ playbook_dir }}/../servers/{{ inventory_hostname }}/", dest: "{{ project_dir }}/", delete: false, rsync_opts: ["--exclude=.env.example", "--exclude=*.j2"] } },
      { name: "Environment file", "ansible.builtin.template": { src: "{{ playbook_dir }}/../servers/{{ inventory_hostname }}/.env.j2", dest: "{{ project_dir }}/.env", mode: "0600" } },
      { name: "Monitoring config", "ansible.builtin.template": { src: "{{ playbook_dir }}/../servers/{{ inventory_hostname }}/monitoring/prometheus.yml.j2", dest: "{{ project_dir }}/monitoring/prometheus.yml", mode: "0644" }, when: "monitoring_host | default(false)" },
      { name: "Backup credentials", "ansible.builtin.copy": { dest: "/etc/preflight/backup.env", content: "{{ backup_env }}", mode: "0600" }, when: "backup_env is defined" },
      { name: "Install systemd units", "ansible.builtin.copy": { src: "{{ item }}", dest: "/etc/systemd/system/", mode: "0644" }, with_fileglob: ["{{ playbook_dir }}/../servers/{{ inventory_hostname }}/systemd/*"], notify: "reload systemd" },
      { name: "Make backup scripts executable", "ansible.builtin.shell": "chmod 0750 {{ project_dir }}/backup/*.sh || true" },
      { name: "Start containers", "ansible.builtin.command": "docker compose up -d --remove-orphans --pull missing", args: { chdir: "{{ project_dir }}" } },
      { name: "Enable timers", "ansible.builtin.shell": "for t in {{ project_dir }}/systemd/*.timer; do [ -e \"$t\" ] && systemctl enable --now \"$(basename \"$t\")\"; done", args: { executable: "/bin/bash" } },
    ];
    const playbook = [
      {
        name: `Bootstrap and deploy ${this.project}`,
        hosts: "all",
        become: true,
        vars_files: ["vars/{{ inventory_hostname }}.yml"],
        tasks,
        handlers: [
          { name: "restart ssh", "ansible.builtin.service": { name: "ssh", state: "restarted" } },
          { name: "restart docker", "ansible.builtin.service": { name: "docker", state: "restarted" } },
          { name: "reload systemd", "ansible.builtin.systemd": { daemon_reload: true } },
        ],
      },
    ];
    const files: Record<string, string> = {
      "selfhost/ansible/inventory.yml": `${header(this.ctx, "Ansible inventory")}\n# Export HOST_<SERVER>_PUBLIC / HOST_<SERVER> (public / private IPs) from terraform output, or edit the hosts.\n${stringify(inventory)}`,
      "selfhost/ansible/site.yml": `${header(this.ctx, "Ansible playbook: harden, install Docker and host agents, deploy, enable backups")}\n# ansible-galaxy collection install community.general ansible.posix\n# ansible-playbook -i inventory.yml site.yml\n${stringify(playbook, { lineWidth: 200 })}`,
    };
    for (const s of this.report.servers) {
      const residents = this.residents(s);
      const publicPorts = [...new Set(residents.filter((c) => c.profile?.public && !c.profile.hostAgent).flatMap((c) => c.profile!.ports))].map(String);
      const agents = residents.filter((c) => c.profile?.hostAgent && c.typeId !== "ops.backup").map((c) => HOST_AGENTS[c.profile!.image] ?? { install: `echo 'install ${c.label} by hand'`, creates: `/etc/preflight/${slug(c.id)}` });
      if (this.vpn?.typeRef === "tailscale" && !residents.includes(this.vpn)) agents.push(HOST_AGENTS["host:tailscale"]);
      if (residents.some((c) => c.profile?.public && c.profile.ports.includes(51820))) publicPorts.push("51820/udp");
      const sysctls: Record<string, string> = { "vm.swappiness": "10" };
      if (residents.some((c) => c.typeId === "storage.redis")) sysctls["vm.overcommit_memory"] = "1";
      if (residents.some((c) => c.typeId === "storage.search" || c.profile?.image.includes("elasticsearch") || c.profile?.image.includes("opensearch"))) sysctls["vm.max_map_count"] = "262144";
      const vpnCidr = this.vpn?.typeRef === "tailscale" ? "100.64.0.0/10" : this.vpn?.typeRef === "wireguard" ? "10.8.0.0/24" : "any";
      const line = s.line ? getHostLine(s.line) : undefined;
      const vars = {
        swap_gb: s.memGb <= 8 ? 2 : 4,
        sysctls,
        ssh_from: vpnCidr,
        public_ports: publicPorts,
        private_cidr: line?.freePrivateTraffic ? "10.0.0.0/16" : "127.0.0.1/32",
        host_agents: agents,
        owned_dirs: this.ownedDirs.get(s.id) ?? [],
        monitoring_host: this.monitoring?.host === s.id,
      };
      files[`selfhost/ansible/vars/${slug(s.id)}.yml`] = `# ${s.label}: ${s.planTitle}\n${vpnCidr === "any" ? "# No VPN in the design: SSH is open to the internet (key-only, fail2ban recommended).\n" : ""}${stringify(vars)}`;
    }
    return files;
  }

  cloudInit(s: ServerReport): string {
    const doc = {
      users: [{ name: "deploy", groups: ["sudo", "docker"], shell: "/bin/bash", sudo: "ALL=(ALL) NOPASSWD:ALL", ssh_authorized_keys: ["${ssh_public_key}"] }],
      package_update: true,
      packages: ["python3", "rsync", "ufw"],
      write_files: [{ path: "/etc/ssh/sshd_config.d/10-preflight.conf", content: "PasswordAuthentication no\nPermitRootLogin prohibit-password\n" }],
      runcmd: ["ufw default deny incoming", "ufw allow 22/tcp", "ufw --force enable", "systemctl restart ssh"],
    };
    return `#cloud-config\n# First boot of ${s.label} (${s.planTitle}). Terraform injects ssh_public_key; ansible does the rest.\n${stringify(doc)}`;
  }

  // ---------------------------------------------------------------- terraform
  terraform(): Record<string, string> {
    const byProvider = new Map<string, ServerReport[]>();
    for (const s of this.report.servers) {
      const line = s.line ? getHostLine(s.line) : undefined;
      if (!line?.terraform || !["hcloud", "digitalocean", "linode"].includes(line.terraform)) continue;
      if (s.plan.startsWith("hetzner.ax") || s.plan.startsWith("hetzner.gex")) continue;
      byProvider.set(line.terraform, [...(byProvider.get(line.terraform) ?? []), s]);
    }
    if (!byProvider.size) return {};
    const blocks: HclBlock[] = [];
    const required: Record<string, unknown> = {};
    const outputs: HclBlock[] = [];
    blocks.push(block("variable", ["ssh_public_key"], { type: raw("string"), description: "Public key installed for the deploy user" }));
    if (byProvider.has("hcloud")) {
      required.hcloud = { source: "hetznercloud/hcloud", version: "~> 1.52" };
      blocks.push(block("variable", ["hcloud_token"], { type: raw("string"), sensitive: true }));
      blocks.push(block("provider", ["hcloud"], { token: raw("var.hcloud_token") }));
      blocks.push(block("resource", ["hcloud_ssh_key", "deploy"], { name: `${this.project}-deploy`, public_key: raw("var.ssh_public_key") }));
      blocks.push(block("resource", ["hcloud_network", "private"], { name: `${this.project}-private`, ip_range: "10.0.0.0/16" }));
      blocks.push(block("resource", ["hcloud_network_subnet", "private"], { network_id: raw("hcloud_network.private.id"), type: "cloud", network_zone: "eu-central", ip_range: "10.0.1.0/24" }));
      byProvider.get("hcloud")!.forEach((s, k) => {
        const n = tf(s.id);
        const pub = this.publicPorts(s);
        blocks.push(
          block(
            "resource",
            ["hcloud_firewall", n],
            { name: `${this.project}-${slug(s.id)}` },
            [
              block("rule", [], { direction: "in", protocol: "tcp", port: "22", source_ips: ["0.0.0.0/0", "::/0"] }),
              ...pub.map((port) => block("rule", [], { direction: "in", protocol: port.endsWith("/udp") ? "udp" : "tcp", port: port.replace("/udp", ""), source_ips: ["0.0.0.0/0", "::/0"] })),
            ],
            `Public ports of ${s.label}; everything else is private-network only`,
          ),
        );
        blocks.push(
          block(
            "resource",
            ["hcloud_server", n],
            {
              name: slug(s.id),
              server_type: s.plan.replace("hetzner.", ""),
              image: str(this.arch.byId.get(s.id)!.params, "os", "ubuntu-24.04"),
              location: s.location || "nbg1",
              ssh_keys: [raw("hcloud_ssh_key.deploy.id")],
              firewall_ids: [raw(`hcloud_firewall.${n}.id`)],
              user_data: raw(`templatefile("\${path.module}/../cloud-init/${slug(s.id)}.yaml", { ssh_public_key = var.ssh_public_key })`),
              backups: this.arch.byId.get(s.id)!.params.providerBackups === true,
              labels: { project: this.project, preflight: "true" },
            },
            [block("network", [], { network_id: raw("hcloud_network.private.id"), ip: `10.0.1.${10 + k}` })],
            `${s.label}: ${s.planTitle} (${formatMoney(s.serverMonthly)}/month)`,
          ),
        );
        const vol = num(this.arch.byId.get(s.id)!.params, "volumeGb", 0);
        if (vol > 0) blocks.push(block("resource", ["hcloud_volume", n], { name: `${slug(s.id)}-data`, size: vol, server_id: raw(`hcloud_server.${n}.id`), automount: true, format: "ext4" }));
        outputs.push(block("output", [`${n}_public_ip`], { value: raw(`hcloud_server.${n}.ipv4_address`) }), block("output", [`${n}_private_ip`], { value: `10.0.1.${10 + k}` }));
      });
    }
    if (byProvider.has("digitalocean")) {
      required.digitalocean = { source: "digitalocean/digitalocean", version: "~> 2.55" };
      blocks.push(block("variable", ["do_token"], { type: raw("string"), sensitive: true }));
      blocks.push(block("provider", ["digitalocean"], { token: raw("var.do_token") }));
      blocks.push(block("resource", ["digitalocean_ssh_key", "deploy"], { name: `${this.project}-deploy`, public_key: raw("var.ssh_public_key") }));
      const region = byProvider.get("digitalocean")![0].location || "fra1";
      blocks.push(block("resource", ["digitalocean_vpc", "private"], { name: `${this.project}-private`, region, ip_range: "10.10.0.0/16" }));
      for (const s of byProvider.get("digitalocean")!) {
        const n = tf(s.id);
        blocks.push(
          block(
            "resource",
            ["digitalocean_droplet", n],
            {
              name: slug(s.id),
              size: s.plan.replace("do.", ""),
              image: "ubuntu-24-04-x64",
              region: s.location || region,
              vpc_uuid: raw("digitalocean_vpc.private.id"),
              ssh_keys: [raw("digitalocean_ssh_key.deploy.fingerprint")],
              user_data: raw(`templatefile("\${path.module}/../cloud-init/${slug(s.id)}.yaml", { ssh_public_key = var.ssh_public_key })`),
              backups: this.arch.byId.get(s.id)!.params.providerBackups === true,
              monitoring: true,
            },
            [],
            `${s.label}: ${s.planTitle} (${formatMoney(s.serverMonthly)}/month)`,
          ),
        );
        const pub = this.publicPorts(s);
        blocks.push(
          block("resource", ["digitalocean_firewall", n], { name: `${this.project}-${slug(s.id)}`, droplet_ids: [raw(`digitalocean_droplet.${n}.id`)] }, [
            block("inbound_rule", [], { protocol: "tcp", port_range: "22", source_addresses: ["0.0.0.0/0", "::/0"] }),
            ...pub.map((port) => block("inbound_rule", [], { protocol: port.endsWith("/udp") ? "udp" : "tcp", port_range: port.replace("/udp", ""), source_addresses: ["0.0.0.0/0", "::/0"] })),
            block("inbound_rule", [], { protocol: "tcp", port_range: "1-65535", source_addresses: ["10.10.0.0/16"] }),
            block("outbound_rule", [], { protocol: "tcp", port_range: "1-65535", destination_addresses: ["0.0.0.0/0", "::/0"] }),
            block("outbound_rule", [], { protocol: "udp", port_range: "1-65535", destination_addresses: ["0.0.0.0/0", "::/0"] }),
          ]),
        );
        const vol = num(this.arch.byId.get(s.id)!.params, "volumeGb", 0);
        if (vol > 0) {
          blocks.push(block("resource", ["digitalocean_volume", n], { name: `${slug(s.id)}-data`, region: s.location || region, size: vol, initial_filesystem_type: "ext4" }));
          blocks.push(block("resource", ["digitalocean_volume_attachment", n], { droplet_id: raw(`digitalocean_droplet.${n}.id`), volume_id: raw(`digitalocean_volume.${n}.id`) }));
        }
        outputs.push(block("output", [`${n}_public_ip`], { value: raw(`digitalocean_droplet.${n}.ipv4_address`) }), block("output", [`${n}_private_ip`], { value: raw(`digitalocean_droplet.${n}.ipv4_address_private`) }));
      }
    }
    if (byProvider.has("linode")) {
      required.linode = { source: "linode/linode", version: "~> 3.0" };
      blocks.push(block("variable", ["linode_token"], { type: raw("string"), sensitive: true }));
      blocks.push(block("provider", ["linode"], { token: raw("var.linode_token") }));
      for (const s of byProvider.get("linode")!) {
        const n = tf(s.id);
        blocks.push(
          block(
            "resource",
            ["linode_instance", n],
            { label: slug(s.id), type: s.plan.replace("linode.", ""), image: "linode/ubuntu24.04", region: s.location || "eu-central", authorized_keys: [raw("trimspace(var.ssh_public_key)")], private_ip: true },
            [],
            `${s.label}: ${s.planTitle} (${formatMoney(s.serverMonthly)}/month)`,
          ),
        );
        outputs.push(block("output", [`${n}_public_ip`], { value: raw(`one(linode_instance.${n}.ipv4)`) }), block("output", [`${n}_private_ip`], { value: raw(`linode_instance.${n}.private_ip_address`) }));
      }
    }
    const tfBlock = block("terraform", [], { required_version: ">= 1.6" }, [block("required_providers", [], required as never)]);
    return {
      "selfhost/terraform/main.tf": `${header(this.ctx, "Servers, private network, volumes and firewalls")}\n\n${renderAll([tfBlock, ...blocks])}`,
      "selfhost/terraform/outputs.tf": renderAll(outputs),
    };
  }

  publicPorts(s: ServerReport): string[] {
    const ports = new Set<string>();
    for (const c of this.residents(s)) {
      if (!c.profile?.public) continue;
      for (const p of c.profile.ports) ports.add(p === 51820 ? "51820/udp" : String(p));
      if (c.profile.image.startsWith("caddy")) ports.add("443/udp");
    }
    return [...ports];
  }

  // ---------------------------------------------------------------- README
  readme(files: Record<string, string>): string {
    const h = this.report;
    const cur = this.arch.settings.currency;
    const fx = this.arch.settings.fx;
    const m = (usd: number) => formatMoney(usd * fx, cur);
    const t = h.totals;
    const L: string[] = [
      `# Self-hosting runbook: ${this.arch.name}`,
      "",
      this.arch.description ?? "",
      "",
      "Generated by Preflight from the simulated design. Sizes, limits and schedules come from the peak-load analysis;",
      "regenerate after changing the spec rather than editing by hand.",
      "",
      "## Servers",
      "",
      "| Server | Plan | vCPU / RAM / disk | Location | Fits | Server | Ops (h/month) |",
      "|---|---|---|---|---|---|---|",
      ...h.servers.map((s) => `| ${s.label} | ${s.planTitle} | ${s.vcpu} ${s.dedicatedCpu ? "dedicated" : "shared"} / ${s.memGb} GB / ${s.diskGb} GB | ${s.location || "-"} | ${s.fits ? "yes" : "**no**"} | ${m(s.serverMonthly + s.overageMonthly)} | ${formatNumber(s.labourHours)} |`),
      "",
      `Servers ${m(t.serversMonthly)}/month${t.overageMonthly ? ` + ${m(t.overageMonthly)} traffic overage` : ""}; ops work ≈ ${formatNumber(t.labourHours)} h/month${t.labourRate ? ` (${m(t.labourMonthly)} at ${m(t.labourRate)}/h)` : ""}; whole design ${m(t.designMonthly)}/month.`,
      h.availability ? `Expected availability of the data path ≈ ${(h.availability.value * 100).toFixed(2)}% (${formatNumber(h.availability.downtimeMinutesPerMonth)} min/month).` : "",
      "",
      "## What runs where",
      "",
    ];
    for (const s of h.servers) {
      L.push(`### ${s.label}`, "", "| Component | Image | Limits | Ports |", "|---|---|---|---|");
      for (const r of s.residents) {
        const c = this.arch.byId.get(r.id)!;
        const exposure = c.profile?.public ? "public" : this.reachedRemotely(c) ? "private network" : "local only";
        L.push(`| ${r.label} | \`${r.image ?? "-"}\`${r.hostAgent ? " (host install)" : ""} | ${formatNumber(r.cpu)} vCPU, ${formatNumber(r.memGb)} GB | ${r.ports.length ? `${r.ports.join(", ")} (${exposure})` : "-"} |`);
      }
      L.push("");
    }
    L.push(
      "## Deploy",
      "",
      "```bash",
      ...(files["selfhost/terraform/main.tf"] ? ["cd selfhost/terraform && terraform init && terraform apply   # servers, private network, volumes, firewalls", "terraform output                                               # export the IPs as HOST_<SERVER>_PUBLIC / HOST_<SERVER>"] : ["# Create the servers in the provider console (no Terraform provider for this line); use cloud-init/<server>.yaml as user data."]),
      "cd ../ansible && ansible-galaxy collection install community.general ansible.posix",
      "export ACME_EMAIL=... RESTIC_PASSWORD=... # every secret listed in servers/*/.env.example (ansible renders .env from .env.j2)",
      "ansible-playbook -i inventory.yml site.yml                       # harden, firewall, Docker, deploy, timers",
      "```",
      "",
      "Then point DNS at the public server(s) and check `docker compose ps` on each server.",
      "",
      "Notes:",
      "- Docker-published ports bypass UFW. Only proxies publish on all interfaces; everything reached from another server binds to `${PRIVATE_IP}` only.",
      "- Containers keep logs to 30 MB each (json-file rotation) so logs cannot fill the disk.",
      `- ${this.vpn ? `SSH is allowed from the ${this.vpn.label} network only.` : "No VPN in the design: SSH is open (key-only). Add Tailscale or WireGuard to close it."}`,
      "",
      "## Backups and restore",
      "",
    );
    const prot = h.protection.filter((p) => p.needsBackup || p.backups.length);
    if (!prot.length) L.push("_No stateful data on the servers._", "");
    else {
      L.push("| Data | Backup | Destination | RPO | RTO | Stored |", "|---|---|---|---|---|---|");
      for (const p of prot) {
        if (!p.backups.length) L.push(`| ${p.label} | **none** | - | ∞ | ∞ | - |`);
        for (const b of p.backups) L.push(`| ${p.label} | ${b.label} (${b.method}) | ${b.destination} | ${formatDuration(b.rpo)} | ${formatDuration(b.rto)} | ${formatNumber(b.storedGb)} GB |`);
      }
      L.push(
        "",
        "Restore (on a fresh server after `ansible-playbook`):",
        "",
        "```bash",
        "set -a; . /etc/preflight/backup.env; set +a",
        "restic snapshots --tag <backup-name>                     # pick a snapshot",
        "restic dump latest <name>.sql | docker compose exec -T <db> psql -U app          # logical dumps",
        "restic restore latest --target /                         # volumes (stop the container first)",
        "```",
        "",
        "Rehearse it: restore into a scratch server monthly, then set `restoreTested: true` on the backup in the spec.",
        "",
      );
    }
    L.push(
      "## Losing a server",
      "",
      "1. `terraform apply` recreates it (same private IP), or create it by hand with its cloud-init file.",
      "2. `ansible-playbook -i inventory.yml site.yml --limit <server>` reinstalls everything.",
      "3. Restore its data from the backups above; residents without backups start empty.",
      "",
      ...h.servers.map((s) => {
        const ps = h.protection.filter((p) => p.host === s.id && p.backups.length);
        const rto = ps.length ? Math.max(...ps.map((p) => p.rto)) : 1800;
        return `- ${s.label}: ~${formatDuration(rto)} to recover (rebuild + restore at the configured restore throughput).`;
      }),
      "",
      "## Monitoring",
      "",
      this.monitoring
        ? `Prometheus on ${this.arch.byId.get(this.monitoring.host!)!.label} scrapes node-exporter (:9100) and cAdvisor (:9338) on every server. Alerts: server down, disk < 15% / full in 3 days, memory, OOM kills, CPU saturation and steal, restart loops${this.arch.components.some((c) => c.typeId === "ops.backup") ? ", stale backups (scripts write preflight_backup_last_success_timestamp)" : ""}.`
        : "No metrics stack in the design. Add `prometheus.self_hosted` + `grafana.oss` (or Netdata/Beszel) and regenerate.",
      this.loki ? `Container logs ship to Loki on ${this.arch.byId.get(this.loki.host!)!.label} through Grafana Alloy.` : "",
      "",
      "## Upgrades",
      "",
      "- Security updates install automatically (unattended-upgrades); reboot in a quiet window when `/var/run/reboot-required` exists.",
      "- Images are pinned: bump a tag in `compose.yaml`, then `docker compose pull && docker compose up -d` server by server.",
      "- Take a backup before upgrading a database major version.",
      "",
      "## Capacity",
      "",
      ...h.servers.map((s) => `- ${s.label}: CPU ${formatNumber(s.cpuPeak)} of ${formatNumber(s.availableCpu)} vCPU at peak, memory ${formatNumber(s.memReserved)} of ${formatNumber(s.availableMemGb)} GB, disk ${formatNumber(s.diskUsedGb, 0)} of ${s.diskGb} GB${s.daysToDiskFull !== undefined ? ` (full in ~${Math.round(s.daysToDiskFull)} days)` : ""}, traffic ${formatNumber(s.publicOutTbMonth)} TB/month${s.suggestion ? `. Suggested plan: ${s.suggestion.title} (${s.suggestion.delta >= 0 ? `saves ${m(s.suggestion.delta)}` : `+${m(-s.suggestion.delta)}`}/month).` : "."}`),
      "",
    );
    return L.filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n");
  }
}

const tf = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");

function unit(description: string, exec: string, envFile?: string): string {
  return ["[Unit]", `Description=${description}`, "Wants=network-online.target", "After=network-online.target docker.service", "", "[Service]", "Type=oneshot", ...(envFile ? [`EnvironmentFile=${envFile}`] : []), `ExecStart=${exec}`, "Nice=10", "IOSchedulingClass=idle", ""].join("\n");
}

function timer(description: string, calendar: string, note?: string): string {
  // Spread daily/hourly jobs a little; frequent ones (every few minutes) must not be delayed.
  const frequent = /^\*:0\/\d+$/.test(calendar);
  return ["[Unit]", `Description=${description}`, ...(note ? [`# ${note}`] : []), "", "[Timer]", `OnCalendar=${calendar}`, ...(frequent ? ["AccuracySec=10s"] : ["RandomizedDelaySec=5m"]), "Persistent=true", "", "[Install]", "WantedBy=timers.target", ""].join("\n");
}

/** Kafka-protocol brokers need an internal and an external listener so other servers can reach them. */
function isBroker(c: ResolvedComponent): boolean {
  return c.typeId === "stream.kafka" && !!c.profile && (c.profile.image.startsWith("apache/kafka") || c.profile.image.startsWith("redpandadata/redpanda"));
}

function brokerConfig(c: ResolvedComponent, name: string, remote: boolean, env: Record<string, string>): Record<string, unknown> {
  if (!isBroker(c)) return {};
  const external = remote ? "${PRIVATE_IP}" : "127.0.0.1";
  const retentionMs = Math.round(Math.min(num(c.params, "retention", 86400), 3650 * 86400) * 1000);
  if (c.profile!.image.startsWith("redpandadata/redpanda")) {
    return {
      command: ["redpanda", "start", "--mode", "dev-container", "--smp", "1", "--kafka-addr", "internal://0.0.0.0:9092,external://0.0.0.0:19092", "--advertise-kafka-addr", `internal://${name}:9092,external://${external}:19092`, "--set", `redpanda.log_retention_ms=${retentionMs}`],
    };
  }
  Object.assign(env, {
    KAFKA_NODE_ID: "1",
    KAFKA_PROCESS_ROLES: "broker,controller",
    KAFKA_LISTENERS: "INTERNAL://:9092,EXTERNAL://:19092,CONTROLLER://:9093",
    KAFKA_ADVERTISED_LISTENERS: `INTERNAL://${name}:9092,EXTERNAL://${external}:19092`,
    KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: "INTERNAL:PLAINTEXT,EXTERNAL:PLAINTEXT,CONTROLLER:PLAINTEXT",
    KAFKA_INTER_BROKER_LISTENER_NAME: "INTERNAL",
    KAFKA_CONTROLLER_LISTENER_NAMES: "CONTROLLER",
    KAFKA_CONTROLLER_QUORUM_VOTERS: "1@localhost:9093",
    KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: "1",
    KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: "1",
    KAFKA_LOG_RETENTION_MS: String(retentionMs),
    KAFKA_NUM_PARTITIONS: String(Math.max(1, Math.round(num(c.params, "partitions", 12)))),
  });
  return {};
}

function script(title: string, r: Restic, body: string[], heartbeatVar?: string, jobName?: string): string {
  return [
    "#!/usr/bin/env bash",
    `# ${title}`,
    "# Environment (from /etc/preflight/backup.env):",
    ...Object.keys(r.env).map((k) => `#   ${k}`),
    "set -euo pipefail",
    `export RESTIC_REPOSITORY="${r.repo}"`,
    "restic cat config >/dev/null 2>&1 || restic init",
    ...body,
    ...(jobName ? [`echo "preflight_backup_last_success_timestamp{job_name=\\"${jobName}\\"} $(date +%s)" > /var/lib/node_exporter/textfile/${jobName}.prom.$$ && mv /var/lib/node_exporter/textfile/${jobName}.prom.$$ /var/lib/node_exporter/textfile/${jobName}.prom`] : []),
    ...(heartbeatVar ? [`curl -fsS -m 10 --retry 5 "\${${heartbeatVar}}" >/dev/null || true`] : []),
    "",
  ].join("\n");
}

const HOST_AGENTS: Record<string, { install: string; creates: string }> = {
  "host:docker": { install: "true", creates: "/usr/bin/docker" },
  "host:tailscale": { install: "curl -fsSL https://tailscale.com/install.sh | sh && tailscale up --authkey \"{{ lookup('env', 'TS_AUTHKEY') }}\" --ssh", creates: "/usr/bin/tailscale" },
  "host:wireguard": { install: "apt-get install -y wireguard && echo 'configure /etc/wireguard/wg0.conf' > /etc/preflight-wireguard", creates: "/usr/bin/wg" },
  "host:fail2ban": { install: "apt-get install -y fail2ban && systemctl enable --now fail2ban", creates: "/usr/bin/fail2ban-client" },
  "host:coolify": { install: "curl -fsSL https://cdn.coollabs.io/coolify/install.sh | bash", creates: "/data/coolify" },
  "host:dokploy": { install: "curl -sSL https://dokploy.com/install.sh | sh", creates: "/etc/dokploy" },
  "host:caprover": { install: "docker run -p 80:80 -p 443:443 -p 3000:3000 -e ACCEPTED_TERMS=true -v /var/run/docker.sock:/var/run/docker.sock -v /captain:/captain caprover/caprover", creates: "/captain" },
  "host:dokku": { install: "wget -NP . https://dokku.com/install/v0.35.20/bootstrap.sh && DOKKU_TAG=v0.35.20 bash bootstrap.sh", creates: "/usr/bin/dokku" },
  "host:kamal-proxy": { install: "true  # kamal setup (from your laptop/CI) installs kamal-proxy", creates: "/usr/bin/docker" },
  "host:k3s": { install: "curl -sfL https://get.k3s.io | sh -", creates: "/usr/local/bin/k3s" },
  "host:microk8s": { install: "snap install microk8s --classic", creates: "/snap/bin/microk8s" },
  "host:docker-swarm": { install: "docker swarm init --advertise-addr {{ private_ip }}", creates: "/var/lib/docker/swarm/state.json" },
  "host:nomad": { install: "apt-get install -y nomad", creates: "/usr/bin/nomad" },
  "host:pgbackrest": { install: "apt-get install -y pgbackrest", creates: "/usr/bin/pgbackrest" },
  "host:wal-g": { install: "curl -fsSL -o /usr/local/bin/wal-g https://github.com/wal-g/wal-g/releases/download/v3.0.7/wal-g-pg-ubuntu-22.04-amd64 && chmod +x /usr/local/bin/wal-g", creates: "/usr/local/bin/wal-g" },
  "host:signoz": { install: "git clone -b main https://github.com/SigNoz/signoz.git /opt/signoz && cd /opt/signoz/deploy/docker && docker compose up -d", creates: "/opt/signoz" },
  "host:sentry": { install: "git clone https://github.com/getsentry/self-hosted.git /opt/sentry && cd /opt/sentry && ./install.sh --skip-user-creation --no-report-self-hosted-issues", creates: "/opt/sentry" },
  "host:harbor": { install: "echo 'download the Harbor online installer from github.com/goharbor/harbor/releases' > /etc/preflight-harbor", creates: "/etc/preflight-harbor" },
  "host:netbird": { install: "curl -fsSL https://pkgs.netbird.io/install.sh | sh", creates: "/usr/bin/netbird" },
};

const ALLOY_CONFIG = `// Ships container logs to Loki (Grafana Alloy).
discovery.docker "containers" {
  host = "unix:///var/run/docker.sock"
}

discovery.relabel "containers" {
  targets = discovery.docker.containers.targets
  rule {
    source_labels = ["__meta_docker_container_name"]
    regex         = "/(.*)"
    target_label  = "container"
  }
}

loki.source.docker "containers" {
  host       = "unix:///var/run/docker.sock"
  targets    = discovery.relabel.containers.output
  forward_to = [loki.write.default.receiver]
}

loki.write "default" {
  endpoint {
    url = sys.env("LOKI_URL")
  }
}
`;

const CLICKHOUSE_BACKUPS_XML = `<clickhouse>
  <!-- Allows BACKUP ... TO File('/backups/...') used by the generated backup script. -->
  <backups>
    <allowed_path>/backups/</allowed_path>
  </backups>
</clickhouse>
`;

export function planSummary(planId: string): string {
  const p = getHostPlan(planId);
  return p ? `${p.provider} ${p.title}` : planId;
}
