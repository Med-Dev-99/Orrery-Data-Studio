import { ArchiveRestore, CircleAlert, CircleCheck, Cpu, Globe, Hammer, HardDrive, MemoryStick, Network, Plus, Server, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { formatDuration, formatMoney, formatNumber, formatPct, getPreset, type ServerReport } from "@preflight/core";
import { useStore } from "../store";
import { ProductTile } from "../icons";
import { Badge, Button, Card, CardTitle, cn, Empty, Meter, Stat, Table, Tip } from "../components/ui";

const ESSENTIALS: Array<{ role: string[]; label: string; add: string; why: string }> = [
  { role: ["proxy"], label: "Reverse proxy / TLS", add: "caddy", why: "TLS termination and a single public entry point" },
  { role: ["monitoring", "metrics", "observability"], label: "Metrics & dashboards", add: "prometheus.self_hosted", why: "CPU steal, full disks and OOM kills become visible" },
  { role: ["uptime"], label: "External uptime check", add: "uptimerobot", why: "Outages are noticed before customers complain" },
  { role: ["backup"], label: "Offsite backups", add: "restic", why: "A lost disk is a restore, not a catastrophe" },
  { role: ["vpn", "access"], label: "Private admin access", add: "tailscale", why: "SSH and admin UIs off the internet" },
  { role: ["logs"], label: "Central logs", add: "loki.self_hosted", why: "Search logs after a container restarts" },
  { role: ["firewall", "waf"], label: "Firewall / intrusion prevention", add: "crowdsec", why: "Blocks brute force and scanners" },
];

function ServerCard({ s }: { s: ServerReport }) {
  const arch = useStore((st) => st.arch)!;
  const st = useStore.getState();
  const cur = arch.settings.currency;
  const c = arch.byId.get(s.id)!;
  const m = (v: number) => formatMoney(v * arch.settings.fx, cur);
  const rows: Array<{ icon: typeof Cpu; label: string; used: number; total: number; unit: string }> = [
    { icon: Cpu, label: "CPU at peak", used: s.cpuPeak, total: s.availableCpu, unit: "vCPU" },
    { icon: MemoryStick, label: "Memory", used: s.memReserved, total: s.availableMemGb, unit: "GB" },
    { icon: HardDrive, label: "Disk", used: s.diskUsedGb, total: s.diskGb, unit: "GB" },
    { icon: Network, label: "Traffic / month", used: s.publicOutTbMonth, total: s.trafficTb, unit: "TB" },
  ];
  return (
    <Card className={cn("grid gap-2.5", !s.fits && "border-bad/40")}>
      <div className="flex items-start gap-2.5">
        <ProductTile preset={c.preset} type={c.type} size={30} />
        <button className="min-w-0 flex-1 text-left" onClick={() => st.select(s.id)}>
          <div className="truncate text-[12.5px] font-semibold">{s.label}</div>
          <div className="truncate text-[11px] text-muted">
            {s.planTitle} · {s.vcpu} {s.dedicatedCpu ? "dedicated" : "shared"} vCPU · {s.memGb} GB · {s.location || "default location"}
          </div>
        </button>
        <div className="text-right">
          <div className="text-[13px] font-semibold tabular">{m(s.totalMonthly)}</div>
          <div className="text-[10.5px] text-subtle">incl. {formatNumber(s.labourHours)} h ops</div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        {rows.map((r) => (
          <div key={r.label} className="grid gap-1">
            <div className="flex items-center gap-1.5 text-[11px] text-muted">
              <r.icon size={12} className="text-subtle" />
              <span className="flex-1">{r.label}</span>
              <span className="font-mono tabular">
                {formatNumber(r.used)}/{Number.isFinite(r.total) ? formatNumber(r.total) : "∞"} {r.unit}
              </span>
            </div>
            <Meter value={r.used} max={Number.isFinite(r.total) ? r.total : r.used * 10 + 1} height={4} />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        {s.residents.map((r) => (
          <button key={r.id} onClick={() => st.select(r.id)} className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] hover:border-border-strong">
            {r.label}
          </button>
        ))}
        {s.residents.length === 0 && <span className="text-[11px] text-subtle">Empty: drag components into it on the canvas.</span>}
      </div>
      {(s.suggestion || s.overageMonthly > 0 || s.daysToDiskFull !== undefined || s.cpuFactor < 1) && (
        <div className="grid gap-1 border-t border-border pt-2 text-[11.5px]">
          {s.cpuFactor < 1 && <div className="text-bad">CPU contention: residents run at {formatPct(s.cpuFactor)} speed at peak.</div>}
          {s.daysToDiskFull !== undefined && <div className={s.daysToDiskFull < 30 ? "text-bad" : "text-warn"}>Disk full in ~{formatNumber(s.daysToDiskFull, 0)} days ({formatNumber(s.diskGrowthGbPerDay)} GB/day).</div>}
          {s.overageMonthly > 0 && <div className="text-warn">Traffic overage {m(s.overageMonthly)}/month.</div>}
          {s.suggestion && (
            <div className="flex items-center gap-2">
              <span className="flex-1 text-muted">
                {s.suggestion.delta >= 0 ? "Right-size" : "Upsize"} to <b className="font-medium text-foreground">{s.suggestion.title}</b> ({s.suggestion.delta >= 0 ? `-${m(s.suggestion.delta)}` : `+${m(-s.suggestion.delta)}`}/month)
              </span>
              <Button size="sm" variant="soft" onClick={() => st.setParam(s.id, "plan", s.suggestion!.plan)}>
                Apply
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

export function HostingPanel() {
  const analysis = useStore((s) => s.analysis);
  const arch = useStore((s) => s.arch);
  const st = useStore.getState();
  if (!analysis || !arch) return <Empty>The design has errors. See the YAML tab for details.</Empty>;
  const h = analysis.hosting;
  const cur = arch.settings.currency;
  const m = (v: number) => formatMoney(v * arch.settings.fx, cur);
  if (!h.servers.length) {
    return (
      <Empty>
        <Server size={22} className="text-subtle" />
        <b className="text-foreground">Run it on your own servers</b>
        Add a server (Hetzner, DigitalOcean, OVHcloud, a home lab…) from <i>Servers &amp; VPS</i>, then drop self-hosted components into it. Preflight checks CPU, memory, disk and traffic fit, prices ops time, plans backups and generates Compose, Ansible and Terraform.
        <div className="mt-2 flex gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              const id = st.addComponent("hetzner.cloud_cx");
              toast.success("Added a Hetzner CX33", { description: "Drag self-hosted components into its frame." });
              st.select(id);
            }}
          >
            <Plus size={13} /> Add a Hetzner server
          </Button>
          <Button size="sm" onClick={() => st.setPaletteOpen(true)}>
            Browse servers
          </Button>
        </div>
      </Empty>
    );
  }
  const t = h.totals;
  const prot = h.protection.filter((p) => p.needsBackup);
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface p-3 md:grid-cols-6">
        <Stat label="Servers" value={`${t.servers}`} hint={`${formatNumber(t.vcpu)} vCPU · ${formatNumber(t.memGb)} GB`} />
        <Stat label="Servers / month" value={m(t.serversMonthly)} hint={t.overageMonthly > 0 ? `+ ${m(t.overageMonthly)} overage` : "no traffic overage"} />
        <Stat label="Ops work" value={`${formatNumber(t.labourHours)} h/mo`} hint={t.labourRate > 0 ? `${m(t.labourMonthly)} at ${m(t.labourRate)}/h` : "set settings.labourRate"} />
        <Stat label="Total cost of ownership" value={m(t.designMonthly)} hint="servers + services + labour" />
        <Stat label="Availability (est.)" value={h.availability ? formatPct(h.availability.value, 2) : "–"} hint={h.availability ? `${formatNumber(h.availability.downtimeMinutesPerMonth)} min/month` : undefined} tone={h.availability && h.availability.value < 0.995 ? "warn" : undefined} />
        <div className="flex items-center justify-end">
          <Button
            variant="primary"
            onClick={() => {
              useStore.setState({ exportTargets: ["selfhost"] });
              st.setTab("export");
            }}
          >
            <Hammer size={14} /> Generate self-host bundle
          </Button>
        </div>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {h.servers.map((s) => (
          <ServerCard key={s.id} s={s} />
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardTitle right={<ArchiveRestore size={14} className="text-subtle" />}>Data protection</CardTitle>
          {prot.length === 0 ? (
            <div className="text-[12px] text-muted">No stateful data on your servers.</div>
          ) : (
            <Table head={["Data", "Backups", "RPO", "RTO", ""]}>
              {prot.map((p) => (
                <tr key={p.component}>
                  <td>
                    <button className="text-left font-medium hover:underline" onClick={() => st.select(p.component)}>
                      {p.label}
                    </button>
                    <div className="text-[11px] text-subtle">{formatNumber(p.dataGb, 0)} GB</div>
                  </td>
                  <td className="text-muted">{p.backups.length ? p.backups.map((b) => `${b.label} → ${b.destination}`).join("; ") : <span className="text-bad">none</span>}</td>
                  <td className="font-mono tabular">{Number.isFinite(p.rpo) ? formatDuration(p.rpo) : "∞"}</td>
                  <td className="font-mono tabular">{Number.isFinite(p.rto) ? formatDuration(p.rto) : "∞"}</td>
                  <td>{p.backups.length ? p.offsite ? <Badge tone="ok">offsite</Badge> : <Badge tone="bad">same server</Badge> : <Badge tone="bad">at risk</Badge>}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card>
          <CardTitle right={<ShieldCheck size={14} className="text-subtle" />}>Operational essentials</CardTitle>
          <div className="grid gap-1">
            {ESSENTIALS.map((e) => {
              const present = e.role.flatMap((r) => h.roles[r] ?? []);
              const preset = getPreset(e.add);
              return (
                <div key={e.label} className="flex items-center gap-2 rounded-md px-1 py-1">
                  {present.length ? <CircleCheck size={15} className="shrink-0 text-ok" /> : <CircleAlert size={15} className="shrink-0 text-warn" />}
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium">{e.label}</div>
                    <div className="truncate text-[11px] text-subtle">{present.length ? present.map((id) => arch.byId.get(id)?.label ?? id).join(", ") : e.why}</div>
                  </div>
                  {!present.length && preset && (
                    <Tip content={`Add ${preset.title}`}>
                      <Button
                        size="sm"
                        onClick={() => {
                          const id = st.addComponent(e.add);
                          const server = h.servers.find((s) => s.fits) ?? h.servers[0];
                          if (preset.cloud === "self" && server) st.setHost(id, server.id);
                          toast.success(`Added ${preset.title}`);
                        }}
                      >
                        <Plus size={12} /> {preset.title.split(" ")[0]}
                      </Button>
                    </Tip>
                  )}
                </div>
              );
            })}
          </div>
          {h.exposure.length > 0 && (
            <>
              <div className="mt-3 mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-subtle uppercase">
                <Globe size={12} /> Internet-facing
              </div>
              <div className="grid gap-0.5 text-[11.5px]">
                {h.exposure.map((e) => (
                  <div key={e.component} className={cn(e.datastore ? "text-bad" : "text-muted")}>
                    {e.label} on {e.host}
                    {e.ports.length ? ` (:${e.ports.join(", :")})` : ""}
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
