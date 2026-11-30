import { useMemo, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Check, Cpu, HardDrive, Info, LogOut, MemoryStick, Network, Server, SlidersHorizontal, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";
import {
  blastRadius,
  CLOUD_LABELS,
  formatDuration,
  formatMoney,
  formatNumber,
  formatPct,
  getHostPlan,
  HOST_PLANS,
  isPriceRef,
  parseParamScalar,
  PRICE_BOOK,
  residentResources,
  type ParamDef,
  type ResolvedComponent,
} from "@preflight/core";
import { ProductTile } from "./icons";
import { useStore } from "./store";
import { Badge, Button, Card, cn, InfoTip, Input, Meter, SectionLabel, Select, SEVERITY_TONE, Stat, Switch, Tip } from "./components/ui";
import { Goals } from "./studio/Goals";

function display(def: ParamDef, raw: unknown, resolved: unknown, presetDefault: unknown): string {
  if (raw !== undefined && typeof raw !== "object") return String(raw);
  if (raw && typeof raw === "object") return String((raw as { value?: unknown }).value ?? "");
  if (presetDefault !== undefined) return isPriceRef(presetDefault) ? String(resolved ?? "") : String(presetDefault);
  if (def.default !== undefined) return String(def.default);
  return resolved === undefined ? "" : String(typeof resolved === "number" ? Number(resolved.toPrecision(6)) : resolved);
}

function ParamField({ id, def }: { id: string; def: ParamDef }) {
  const spec = useStore((s) => s.spec);
  const arch = useStore((s) => s.arch);
  const raw = spec.components[id]?.params?.[def.key];
  const explicit = raw !== undefined;
  const comp = arch?.byId.get(id);
  const presetDefault = comp?.preset?.params?.[def.key];
  const value = display(def, raw, comp?.params[def.key], presetDefault);
  const [draft, setDraft] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const set = (v: string | number | boolean) => useStore.getState().setParam(id, def.key, v);
  const commit = (v: string) => {
    setDraft(null);
    if (v === value) return;
    if (v.trim() === "") return useStore.getState().setParam(id, def.key, undefined);
    try {
      parseParamScalar(def, v);
      setErr(null);
      const n = Number(v);
      set(v.trim() !== "" && Number.isFinite(n) && !/[a-z%/]/i.test(v) ? n : v);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const ring = explicit ? "border-primary/50" : "";
  let input: ReactNode;
  if (def.kind === "boolean") {
    input = <Switch checked={value === "true"} onCheckedChange={(v) => set(v)} className="justify-self-end" aria-label={def.label} />;
  } else if (def.kind === "enum" && def.options) {
    input = (
      <Select value={value} onChange={(e) => set(e.target.value)} className={explicit ? "[&_select]:border-primary/50" : undefined}>
        {def.options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </Select>
    );
  } else if (def.kind === "ref") {
    const candidates = (arch?.components ?? []).filter((c) => c.id !== id && (!def.refFamily || def.refFamily.includes(c.type.family)));
    input = (
      <Select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">(none)</option>
        {candidates.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </Select>
    );
  } else {
    input = (
      <Input
        className={cn(ring, err && "border-bad")}
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && commit((e.target as HTMLInputElement).value)}
        title={err ?? undefined}
      />
    );
  }
  const price = isPriceRef(presetDefault) ? PRICE_BOOK.get(presetDefault.price) : undefined;
  const tip = `${def.description}${def.provenance ? `\nSource: ${def.provenance}` : ""}${price ? `\nPrice book: ${price.key} (${price.source}, ${price.confidence} confidence)` : ""}${def.uncertainty && !explicit ? `\nUncertain default (±${Math.round(def.uncertainty * 100)}%): sampled in Monte Carlo` : ""}`;
  return (
    <div className="py-1.5">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] items-center gap-2">
        <Tip content={tip} side="left">
          <label className="grid min-w-0 cursor-help">
            <span className="flex items-center gap-1 truncate text-[12px] font-medium text-foreground">
              {def.label}
              {def.tunable ? <SlidersHorizontal size={10} className="shrink-0 text-subtle" aria-label="The Cut cost tool can tune this" /> : null}
            </span>
            {explicit ? (
              <span className="truncate text-[10.5px] text-accent">changed by you</span>
            ) : presetDefault !== undefined ? (
              <span className="truncate text-[10.5px] text-subtle">{price ? "vendor price" : "product default"}</span>
            ) : def.uncertainty ? (
              <span className="truncate text-[10.5px] text-subtle">estimate ±{Math.round(def.uncertainty * 100)}%</span>
            ) : null}
          </label>
        </Tip>
        {input}
      </div>
      {def.description && <p className="m-0 mt-0.5 line-clamp-2 text-[11px] leading-snug text-subtle" title={def.description}>{def.description}</p>}
    </div>
  );
}

function Metric({ label, value, tone, term }: { label: string; value: ReactNode; tone?: "ok" | "warn" | "bad"; term?: string }) {
  return (
    <div className="rounded-[6px] border border-border bg-surface-2/50 px-2.5 py-1.5">
      <Stat label={term ? <span className="flex items-center gap-1">{label} <InfoTip term={term} side="left" /></span> : label} value={value} tone={tone} />
    </div>
  );
}

function GaugeRow({ icon: Icon, label, used, total, unit, detail }: { icon: typeof Cpu; label: string; used: number; total: number; unit: string; detail?: string }) {
  return (
    <div className="grid gap-1 py-1">
      <div className="flex items-center gap-1.5 text-[12px]">
        <Icon size={13} className="text-subtle" />
        <span className="flex-1">{label}</span>
        <span className="font-mono text-[11px] text-muted tabular">
          {formatNumber(used)} / {Number.isFinite(total) ? formatNumber(total) : "∞"} {unit}
        </span>
      </div>
      <Meter value={used} max={Number.isFinite(total) ? total : used * 10 + 1} height={5} />
      {detail && <div className="text-[11px] text-subtle">{detail}</div>}
    </div>
  );
}

function Header({ c }: { c: ResolvedComponent }) {
  const st = useStore.getState();
  return (
    <>
      <div className="flex items-start gap-3">
        <ProductTile preset={c.preset} type={c.type} size={40} />
        <div className="min-w-0 flex-1">
          <input
            className="-mx-1 w-full rounded-[5px] border border-transparent bg-transparent px-1 text-[15px] font-semibold tracking-tight outline-none hover:border-border focus:border-ring"
            title="Click to rename"
            defaultValue={c.label}
            key={c.id + c.label}
            onBlur={(e) => e.target.value !== c.label && st.setComponentField(c.id, "label", e.target.value)}
            aria-label="Component label"
          />
          <div className="truncate text-[11.5px] text-muted">
            {c.preset ? [c.label !== c.preset.title ? c.preset.title : null, c.preset.vendor, CLOUD_LABELS[c.preset.cloud] !== c.preset.vendor ? CLOUD_LABELS[c.preset.cloud] : null].filter(Boolean).join(" · ") : "Generic building block"}
          </div>
        </div>
        <Tip content="Delete component">
          <Button variant="danger" size="icon-sm" onClick={() => st.removeComponent(c.id)} aria-label="Delete component">
            <Trash2 size={15} />
          </Button>
        </Tip>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1">
          <Badge>
            Model <b className="font-semibold text-foreground">{c.type.title}</b>
          </Badge>
          <InfoTip term="behaves-like" />
        </span>
        <code className="truncate text-[10.5px] text-subtle" title="Id used in YAML and exports">{c.id}</code>
      </div>
      <p className="mt-2 mb-0 text-[12px] leading-relaxed text-muted">{c.preset?.description ?? c.type.description}</p>
      {c.preset?.pricing && (
        <div className="mt-2 flex gap-2 rounded-[6px] border border-border bg-surface-2/70 px-2.5 py-2 text-[11.5px] leading-snug text-muted">
          <Info size={14} className="mt-px shrink-0 text-subtle" />
          <span>{c.preset.pricing}</span>
        </div>
      )}
    </>
  );
}

function Params({ c, exclude = [] }: { c: ResolvedComponent; exclude?: string[] }) {
  const [advanced, setAdvanced] = useState(false);
  const params = c.type.params.filter((p) => (advanced || !p.advanced) && !exclude.includes(p.key));
  return (
    <>
      <SectionLabel
        right={
          <label className="flex cursor-pointer items-center gap-1.5 font-sans text-[11px] font-normal tracking-normal text-muted normal-case">
            Advanced <Switch checked={advanced} onCheckedChange={setAdvanced} aria-label="Show advanced settings" />
          </label>
        }
      >
        Settings
      </SectionLabel>
      <p className="mt-0 mb-1 text-[11px] leading-snug text-subtle">Leave a field empty to go back to the default. Hover a name for the source.</p>
      <div className="divide-y divide-border/60">
        {params.map((p) => (
          <ParamField key={p.key} id={c.id} def={p} />
        ))}
      </div>
    </>
  );
}

function Findings({ id }: { id: string }) {
  const analysis = useStore((s) => s.analysis);
  const findings = analysis?.review.findings.filter((f) => f.component === id) ?? [];
  const st = useStore.getState();
  if (!findings.length) return null;
  return (
    <>
      <SectionLabel right={<InfoTip term="finding" side="left" />}>Review findings</SectionLabel>
      <div className="grid gap-1.5">
        {findings.map((f) => (
          <div key={f.id} className="rounded-[6px] border border-border px-2.5 py-2">
            <div className="flex items-start gap-2">
              <Badge tone={SEVERITY_TONE[f.severity]} className="mt-px shrink-0 capitalize">
                {f.severity}
              </Badge>
              <span className="flex-1 text-[12px] leading-snug font-medium">{f.title}</span>
              {f.fix && (
                <Tip content={f.fix.description}>
                  <Button
                    size="sm"
                    variant="soft"
                    onClick={() => {
                      st.applyPatches(f.fix!.patches);
                      toast.success("Fix applied", { description: f.fix!.description });
                    }}
                  >
                    Fix
                  </Button>
                </Tip>
              )}
            </div>
            <div className="mt-1 text-[11.5px] leading-snug text-muted">{f.recommendation}</div>
          </div>
        ))}
      </div>
    </>
  );
}

function ServerInspector({ c }: { c: ResolvedComponent }) {
  const analysis = useStore((s) => s.analysis);
  const arch = useStore((s) => s.arch)!;
  const st = useStore.getState();
  const cur = arch.settings.currency;
  const r = analysis?.hosting.servers.find((s) => s.id === c.id);
  const plan = getHostPlan(String(c.params.plan ?? ""));
  const sameProvider = HOST_PLANS.filter((p) => !plan || p.provider === plan.provider);
  const lines = [...new Set(sameProvider.map((p) => p.line))];
  return (
    <aside className="col-start-3 row-start-2 min-h-0 overflow-y-auto border-l border-border bg-surface p-4" data-tour="inspector">
      <Header c={c} />
      <SectionLabel>Plan</SectionLabel>
      <Select value={String(c.params.plan ?? "custom")} onChange={(e) => st.setParam(c.id, "plan", e.target.value)} aria-label="Server plan">
        {lines.map((line) => (
          <optgroup key={line} label={HOST_PLANS.find((p) => p.line === line)!.provider + " · " + line.split(".").pop()}>
            {sameProvider
              .filter((p) => p.line === line)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} — {p.vcpu} vCPU · {p.memGb} GB · {p.diskGb} GB · {formatMoney(p.usdMonth * arch.settings.fx, cur)}
                </option>
              ))}
          </optgroup>
        ))}
        <option value="custom">Custom (set vCPU, memory, disk, price)</option>
      </Select>
      {plan && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          <Badge>{plan.dedicated ? "dedicated vCPU" : "shared vCPU"}</Badge>
          <Badge>{plan.arch === "arm" ? "Arm64" : "x86-64"}</Badge>
          <Badge>{Number.isFinite(plan.trafficTb) ? `${plan.trafficTb} TB traffic` : "unmetered traffic"}</Badge>
          {plan.gpuGb ? <Badge tone="primary">GPU {plan.gpuGb} GB</Badge> : null}
          <Badge tone={plan.confidence === "high" ? "ok" : plan.confidence === "medium" ? "neutral" : "warn"} title={plan.source}>
            {plan.confidence} confidence price
          </Badge>
        </div>
      )}
      {r && (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Metric label="Server" value={formatMoney((r.serverMonthly + r.overageMonthly) * arch.settings.fx, cur)} />
            <Metric label="Ops time / month" value={`${formatNumber(r.labourHours)} h`} />
            <Metric label="Total" value={formatMoney(r.totalMonthly * arch.settings.fx, cur)} />
          </div>
          <SectionLabel right={<InfoTip term="contention" side="left" />}>Room left at peak</SectionLabel>
          <GaugeRow icon={Cpu} label="CPU" used={r.cpuPeak} total={r.availableCpu} unit="vCPU" detail={r.cpuFactor < 1 ? `Residents slowed to ${formatPct(r.cpuFactor)} by contention` : `${formatNumber(r.cpuReserved)} vCPU of limits on ${r.vcpu} ${r.dedicatedCpu ? "dedicated" : "shared"} vCPU`} />
          <GaugeRow icon={MemoryStick} label="Memory" used={r.memReserved} total={r.availableMemGb} unit="GB" detail={r.memReserved > r.availableMemGb ? "Overcommitted: expect OOM kills" : undefined} />
          <GaugeRow icon={HardDrive} label="Disk" used={r.diskUsedGb} total={r.diskGb} unit="GB" detail={r.daysToDiskFull !== undefined ? `Grows ${formatNumber(r.diskGrowthGbPerDay)} GB/day: full in ${formatNumber(r.daysToDiskFull, 0)} days` : undefined} />
          {Number.isFinite(r.trafficTb) ? (
            <GaugeRow icon={Network} label="Outbound traffic" used={r.publicOutTbMonth} total={r.trafficTb} unit="TB/mo" detail={r.overageMonthly > 0 ? `${formatMoney(r.overageMonthly, cur)}/month overage` : undefined} />
          ) : (
            <GaugeRow icon={Network} label="Outbound traffic (unmetered)" used={r.publicOutTbMonth} total={Infinity} unit="TB/mo" />
          )}
          {r.suggestion && (
            <Card className={cn("mt-3", r.suggestion.delta >= 0 ? "border-ok/30 bg-ok/5" : "border-warn/30 bg-warn/5")}>
              <div className="flex items-start gap-2">
                {r.suggestion.delta >= 0 ? <ArrowDownRight size={15} className="mt-0.5 text-ok" /> : <ArrowUpRight size={15} className="mt-0.5 text-warn" />}
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-semibold">
                    {r.suggestion.delta >= 0 ? "Downsize" : "Upsize"} to {r.suggestion.title}
                  </div>
                  <div className="text-[11.5px] leading-snug text-muted">
                    {r.suggestion.reason}. {r.suggestion.delta >= 0 ? `Saves ${formatMoney(r.suggestion.delta, cur)}` : `+${formatMoney(-r.suggestion.delta, cur)}`}/month.
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="soft"
                  onClick={() => {
                    st.setParam(c.id, "plan", r.suggestion!.plan);
                    toast.success(`${c.label} → ${r.suggestion!.title}`);
                  }}
                >
                  Apply
                </Button>
              </div>
            </Card>
          )}
          <SectionLabel right={<span className="tabular">{r.residents.length}</span>}>Runs here</SectionLabel>
          {r.residents.length === 0 ? (
            <div className="rounded-[6px] border border-dashed border-border-strong px-3 py-4 text-center text-[11.5px] text-muted">Drag self-hosted products (Postgres, ClickHouse, Kafka…) into this server on the canvas, or pick it under “Runs on” in a component.</div>
          ) : (
            <div className="grid gap-px overflow-hidden rounded-[6px] border border-border">
              {r.residents.map((x) => {
                const rc = arch.byId.get(x.id)!;
                return (
                  <div key={x.id} className="group flex items-center gap-2 bg-surface px-2 py-1.5 hover:bg-surface-2">
                    <ProductTile preset={rc.preset} type={rc.type} size={22} />
                    <button className="min-w-0 flex-1 text-left" onClick={() => st.select(x.id)}>
                      <div className="truncate text-[12px] font-medium">{x.label}</div>
                      <div className="truncate font-mono text-[10.5px] text-subtle">
                        {formatNumber(x.cpu)} vCPU · {formatNumber(x.memGb)} GB · {formatNumber(x.diskGb, 0)} GB
                      </div>
                    </button>
                    <Tip content="Move off this server">
                      <Button variant="ghost" size="icon-sm" className="opacity-0 group-hover:opacity-100" onClick={() => st.setHost(x.id, undefined)} aria-label="Move off this server">
                        <LogOut size={13} />
                      </Button>
                    </Tip>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      <Findings id={c.id} />
      <Params c={c} exclude={["plan"]} />
    </aside>
  );
}

function Placement({ c }: { c: ResolvedComponent }) {
  const arch = useStore((s) => s.arch)!;
  const analysis = useStore((s) => s.analysis);
  const st = useStore.getState();
  const servers = arch.components.filter((x) => x.type.model.host);
  if (!c.profile || c.type.kind === "source") return null;
  const res = residentResources(c);
  const server = c.host ? analysis?.hosting.servers.find((s) => s.id === c.host) : undefined;
  return (
    <>
      <SectionLabel right={<InfoTip term="server" side="left" />}>Runs on</SectionLabel>
      <Select value={c.host ?? ""} onChange={(e) => st.setHost(c.id, e.target.value || undefined)} aria-label="Runs on server">
        <option value="">{c.preset?.cloud === "self" ? "Not on a server yet (priced as cloud machines)" : "Managed by the vendor"}</option>
        {servers.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </Select>
      {servers.length === 0 && <div className="mt-1 text-[11px] text-subtle">To run it yourself, add a server from the library (category “Servers &amp; VPS”) and drag this into it.</div>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <Badge>
          <Cpu size={11} /> {formatNumber(res.cpu)} vCPU
        </Badge>
        <Badge>
          <MemoryStick size={11} /> {formatNumber(res.memGb)} GB
        </Badge>
        <Badge>
          <HardDrive size={11} /> {formatNumber(res.diskGb, 0)} GB
        </Badge>
        <code className="truncate text-[10.5px] text-subtle" title="Container image">
          {c.profile.image}
        </code>
      </div>
      {server && <div className="mt-1.5 text-[11px] leading-snug text-subtle">Compute is billed by {server.label}; licences and per-GB fees still apply. Ops ≈ {formatNumber(Number(c.params.opsHours ?? 0))} h/month.</div>}
    </>
  );
}

function CheckItem({ done, title, text, action }: { done: boolean; title: string; text: string; action?: ReactNode }) {
  return (
    <li className="flex gap-2.5 py-1.5">
      <span className={cn("mt-px flex size-4 shrink-0 items-center justify-center rounded-[4px] border", done ? "border-ok bg-ok text-white" : "border-border-strong")}>{done && <Check size={11} strokeWidth={3} />}</span>
      <div className="min-w-0 flex-1">
        <div className={cn("text-[12.5px] font-medium", done && "text-muted line-through decoration-subtle/60")}>{title}</div>
        {!done && <div className="text-[11.5px] leading-snug text-muted">{text}</div>}
        {!done && action}
      </div>
    </li>
  );
}

function Overview() {
  const arch = useStore((s) => s.arch);
  const analysis = useStore((s) => s.analysis);
  const spec = useStore((s) => s.spec);
  const issues = useStore((s) => s.issues);
  const matrix = useStore((s) => s.matrix);
  const cur = arch?.settings.currency ?? "USD";
  const st = useStore.getState();
  const overview = useMemo(() => (analysis ? Object.entries(analysis.avg.costByComponent).sort((a, b) => b[1] - a[1]).slice(0, 6) : []), [analysis]);
  const max = overview[0]?.[1] ?? 1;
  const h = analysis?.hosting;
  const comps = Object.values(spec.components);
  const kinds = arch?.components.map((c) => c.type.kind) ?? [];
  const serious = analysis?.review.findings.filter((f) => f.severity === "critical" || f.severity === "high").length ?? 0;
  const checks = [
    { done: kinds.includes("source"), title: "Add a source", text: "Where data enters: app events, CDC from a database, devices, a SaaS API.", action: <Button size="sm" variant="ghost" className="mt-1 -ml-2 h-6 px-2 text-[11.5px]" onClick={() => window.dispatchEvent(new Event("preflight:quick-add"))}>Add a source</Button> },
    { done: kinds.some((k) => k !== "source"), title: "Add processing or storage", text: "A log, a stream processor, a database, a warehouse or a batch job." },
    { done: (arch?.flows.length ?? 0) > 0, title: "Connect the flow", text: "Drag from an output port (right) to an input port (left)." },
    { done: Object.keys(spec.slos ?? {}).length > 0, title: "Define an SLO", text: "Latency p99, freshness, a cost budget or zero data loss. Add one below." },
    { done: !!matrix && !matrix.running && matrix.rows.length > 0, title: "Simulate every scenario", text: "Run the scenario matrix: one tick-by-tick simulation per scenario.", action: arch ? <Button size="sm" variant="ghost" className="mt-1 -ml-2 h-6 px-2 text-[11.5px]" onClick={() => st.runMatrix()}>Run all scenarios</Button> : undefined },
    { done: !!analysis && serious === 0, title: "Resolve critical findings", text: `${serious || "Any"} critical or high review finding${serious === 1 ? "" : "s"} open.`, action: analysis ? <Button size="sm" variant="ghost" className="mt-1 -ml-2 h-6 px-2 text-[11.5px]" onClick={() => st.setTab("review")}>Open the review</Button> : undefined },
  ];
  const done = checks.filter((c) => c.done).length;
  const errors = issues.filter((i) => i.severity === "error");
  return (
    <aside className="col-start-3 row-start-2 min-h-0 overflow-y-auto border-l border-border bg-surface p-4" data-tour="inspector">
      <div className="eyebrow">Design</div>
      <input
        key={`name-${spec.name}`}
        className="-mx-1 mt-1 w-full rounded-[5px] border border-transparent bg-transparent px-1 text-[16px] font-semibold tracking-tight outline-none hover:border-border focus:border-ring"
        defaultValue={spec.name}
        onBlur={(e) => st.renameDesign(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        aria-label="Design name"
        title="Click to rename"
      />
      <textarea
        key={`desc-${spec.name}-${spec.description ?? ""}`}
        className="-mx-1 mt-0.5 w-full resize-none rounded-[5px] border border-transparent bg-transparent px-1 py-0.5 text-[12.5px] leading-relaxed text-muted outline-none placeholder:text-subtle hover:border-border focus:border-ring"
        rows={2}
        defaultValue={spec.description ?? ""}
        placeholder="What is this platform for? (optional)"
        onBlur={(e) => e.target.value !== (spec.description ?? "") && st.commit((s) => ({ ...s, description: e.target.value || undefined }))}
        aria-label="Description"
      />
      {errors.length > 0 && comps.length > 0 && (
        <div className="mt-2 rounded-[6px] border border-bad/30 bg-bad/5 px-2.5 py-2 text-[11.5px] leading-snug">
          <b className="text-bad">The design has {errors.length} error{errors.length === 1 ? "" : "s"}</b>
          <div className="mt-0.5 text-muted">{errors[0].path}: {errors[0].message}</div>
          <Button size="sm" variant="ghost" className="mt-1 -ml-2 h-6 px-2 text-[11.5px]" onClick={() => st.setTab("yaml")}>Open the YAML tab</Button>
        </div>
      )}
      <SectionLabel right={<span className="font-mono tabular">{done}/{checks.length}</span>}>Preflight checklist</SectionLabel>
      <ul className="m-0 list-none p-0">
        {checks.map((c) => (
          <CheckItem key={c.title} {...c} />
        ))}
      </ul>
      {arch && analysis && (
        <>
          <Goals />
          {h && h.servers.length > 0 && (
            <>
              <SectionLabel right={<InfoTip term="server" side="left" />}>Servers</SectionLabel>
              <div className="grid grid-cols-3 gap-2">
                <Metric label="Servers" value={`${h.totals.servers}`} tone={h.servers.every((s) => s.fits) ? undefined : "bad"} />
                <Metric label="Server cost" value={formatMoney(h.totals.serversMonthly * arch.settings.fx, cur)} />
                <Metric label="Ops / month" value={`${formatNumber(h.totals.labourHours)} h`} />
              </div>
              {h.availability && <div className="mt-1.5 text-[11px] text-subtle">Expected uptime of the data path ≈ {formatPct(h.availability.value, 2)} (about {formatNumber(h.availability.downtimeMinutesPerMonth)} min of downtime a month).</div>}
            </>
          )}
          {overview.length > 0 && (
            <>
              <SectionLabel right={<InfoTip term="cost" side="left" />}>Cost by component</SectionLabel>
              <div className="grid gap-1.5">
                {overview.map(([id, v]) => (
                  <button key={id} className="grid gap-1 rounded-[5px] text-left hover:bg-surface-2/60" onClick={() => st.select(id)}>
                    <div className="flex justify-between gap-2 text-[12px]">
                      <span className="truncate">{arch.byId.get(id)?.label}</span>
                      <b className="font-mono font-medium tabular">{formatMoney(v, cur)}</b>
                    </div>
                    <Meter value={v} max={max} tone="neutral" height={3} />
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      )}
      <p className="mt-6 mb-0 text-[11.5px] leading-relaxed text-subtle">Select a component on the canvas for its metrics and parameters.</p>
    </aside>
  );
}

export function Inspector() {
  const selected = useStore((s) => s.selected);
  const arch = useStore((s) => s.arch);
  const analysis = useStore((s) => s.analysis);
  const sim = useStore((s) => s.sim);
  const spec = useStore((s) => s.spec);
  const [blast, setBlast] = useState<string | null>(null);
  const c = selected ? arch?.byId.get(selected) : undefined;
  const cur = arch?.settings.currency ?? "USD";
  if (!c || !arch) return <Overview />;
  if (c.type.model.host) return <ServerInspector c={c} />;
  const n = analysis?.peak.byId.get(c.id);
  const sn = sim?.nodes.find((x) => x.id === c.id);
  const st = useStore.getState();
  return (
    <aside className="col-start-3 row-start-2 min-h-0 overflow-y-auto border-l border-border bg-surface p-4" data-tour="inspector">
      <Header c={c} />
      {n && c.type.kind !== "pool" && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Metric label={c.type.kind === "source" ? "Peak output" : "Peak input"} term="throughput" value={`${formatNumber(c.type.kind === "source" ? n.lambdaOut : n.lambdaIn)}/s`} />
            {c.type.kind !== "source" && <Metric label="Capacity" term="capacity" value={Number.isFinite(n.mu) && n.mu < 1e11 ? `${formatNumber(n.mu)}/s` : "No limit"} />}
            {c.type.kind !== "source" && <Metric label="Peak utilization" term="load" value={formatPct(n.rho)} tone={n.rho >= 1 ? "bad" : n.rho >= arch.settings.headroom ? "warn" : "ok"} />}
            <Metric label="Cost / month" term="cost" value={formatMoney(analysis!.avg.byId.get(c.id)?.monthlyCost ?? 0, cur)} />
            {c.type.kind !== "source" && <Metric label="Latency p99" term="p99" value={formatDuration(n.latencyP99)} />}
            {sn && <Metric label="Max lag (sim)" term="lag" value={formatDuration(sn.maxLagSeconds)} tone={sn.maxLagSeconds > 60 ? "bad" : undefined} />}
          </div>
          {n.limitedBy && (
            <div className="mt-2 text-[11.5px] text-subtle">
              Limited by: {n.limitedBy}
              {n.blockedBy ? ` · held back by ${arch.byId.get(n.blockedBy)?.label ?? n.blockedBy}` : ""}
            </div>
          )}
        </>
      )}
      <Placement c={c} />
      <Findings id={c.id} />
      <Params c={c} exclude={["host"]} />
      {c.type.kind === "source" && (
        <>
          <SectionLabel right={<InfoTip term="classification" side="left" />}>Data &amp; privacy</SectionLabel>
          <div className="grid grid-cols-[1fr_1.05fr] items-center gap-2 py-1">
            <span className="text-[12px]">Classification</span>
            <Select value={spec.components[c.id]?.data?.classification ?? "internal"} onChange={(e) => st.setData(c.id, { ...(spec.components[c.id]?.data ?? {}), classification: e.target.value as never })}>
              {["public", "internal", "confidential", "pii", "sensitive"].map((o) => (
                <option key={o}>{o}</option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-[1fr_1.05fr] items-center gap-2 py-1">
            <span className="text-[12px]">Residency</span>
            <Input defaultValue={spec.components[c.id]?.data?.residency ?? ""} placeholder="eu / us / …" onBlur={(e) => st.setData(c.id, { ...(spec.components[c.id]?.data ?? {}), residency: e.target.value || undefined })} />
          </div>
        </>
      )}
      {!c.host && (
        <div className="grid grid-cols-[1fr_1.05fr] items-center gap-2 py-1">
          <span className="text-[12px]">Region</span>
          <Input defaultValue={spec.components[c.id]?.region ?? ""} placeholder={arch.settings.region} onBlur={(e) => st.setComponentField(c.id, "region", e.target.value || undefined)} key={c.id + "region"} />
        </div>
      )}
      {c.type.kind !== "pool" && (
        <>
          <SectionLabel right={<InfoTip term="blast-radius" side="left" />}>Blast radius (1 h outage)</SectionLabel>
          {blast === c.id ? (
            (() => {
              const b = blastRadius(arch, c.id, 3600);
              return (
                <Card className="text-[12px] leading-relaxed">
                  {b.summary}
                  {b.upstream.slice(0, 4).map((u) => (
                    <div key={u.id} className="text-[11.5px] text-muted">
                      {u.label}: {u.consequence}
                    </div>
                  ))}
                </Card>
              );
            })()
          ) : (
            <Button size="sm" onClick={() => setBlast(c.id)}>
              <Zap size={13} /> Compute blast radius
            </Button>
          )}
        </>
      )}
      {c.type.failureModes.length > 0 && (
        <>
          <SectionLabel>Failure modes</SectionLabel>
          <div className="grid gap-2">
            {c.type.failureModes.map((f) => (
              <div key={f.id}>
                <div className="text-[12px] font-medium">{f.title}</div>
                <div className="text-[11.5px] leading-snug text-muted">
                  {f.symptom} → {f.mitigation}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {c.host && (
        <div className="mt-4 flex items-center gap-1.5 text-[11px] text-subtle">
          <Server size={12} /> on {arch.byId.get(c.host)?.label}
        </div>
      )}
    </aside>
  );
}
