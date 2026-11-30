import { useState } from "react";
import { CircleCheck, CircleDashed, CircleX, Plus, Trash2 } from "lucide-react";
import { resolveArchitecture, type ArchitectureSpec, type SloSpec } from "@preflight/core";
import { useStore } from "../store";
import { humanize } from "../glossary";
import { Button, cn, Input, InfoTip, Select } from "../components/ui";

type Kind = "cost" | "latency" | "freshness" | "data_loss";

const KINDS: Array<{ kind: Kind; label: string; hint: string }> = [
  { kind: "cost", label: "Cost budget", hint: "Monthly cost must stay under this amount." },
  { kind: "latency", label: "Latency p99", hint: "End-to-end p99 latency from a source to a component must stay under this threshold." },
  { kind: "freshness", label: "Freshness", hint: "Maximum staleness of the data in this component." },
  { kind: "data_loss", label: "Zero data loss", hint: "No record may be dropped, including during peaks and incidents." },
];

function uniqueName(spec: ArchitectureSpec, base: string): string {
  let n = base;
  for (let i = 2; spec.slos?.[n]; i++) n = `${base}_${i}`;
  return n;
}

function AddGoal({ onDone }: { onDone: () => void }) {
  const arch = useStore((s) => s.arch);
  const spec = useStore((s) => s.spec);
  const cur = arch?.settings.currency ?? "USD";
  const [kind, setKind] = useState<Kind>("cost");
  const sources = arch?.components.filter((c) => c.type.kind === "source") ?? [];
  const others = arch?.components.filter((c) => c.type.kind !== "source" && c.type.kind !== "pool" && !c.type.model.host) ?? [];
  const [from, setFrom] = useState(sources[0]?.id ?? "");
  const [to, setTo] = useState(others[others.length - 1]?.id ?? "");
  const [value, setValue] = useState("");
  const [err, setErr] = useState<string>();
  const def = KINDS.find((k) => k.kind === kind)!;

  const save = () => {
    let name: string;
    let slo: SloSpec;
    if (kind === "cost") {
      const n = Number(value.replace(/[^0-9.]/g, ""));
      if (!(n > 0)) return setErr(`Enter a monthly amount in ${cur}, e.g. 5000.`);
      name = uniqueName(spec, "budget");
      slo = { type: "cost", budget: n, description: `Under ${n.toLocaleString()} ${cur} a month` };
    } else if (kind === "latency") {
      if (!from || !to) return setErr("Pick where records start and where they must arrive.");
      if (!value.trim()) return setErr("Enter a time, e.g. 2s or 500ms.");
      name = uniqueName(spec, `${to}_delay`);
      slo = { type: "latency", from, to, percentile: "p99", threshold: value.trim(), description: `99% of records from ${arch?.byId.get(from)?.label} reach ${arch?.byId.get(to)?.label} within ${value.trim()}` };
    } else if (kind === "freshness") {
      if (!to) return setErr("Pick the component whose data must stay fresh.");
      if (!value.trim()) return setErr("Enter a time, e.g. 10m or 1h.");
      name = uniqueName(spec, `${to}_fresh`);
      slo = { type: "freshness", target: to, threshold: value.trim() };
    } else {
      name = uniqueName(spec, "no_data_loss");
      slo = { type: "data_loss", max: 0 };
    }
    const next: ArchitectureSpec = { ...spec, slos: { ...(spec.slos ?? {}), [name]: slo } };
    const r = resolveArchitecture(next);
    const problem = r.issues.find((i) => i.severity === "error" && i.path.startsWith(`slos.${name}`)) ?? (!r.arch ? r.issues.find((i) => i.severity === "error") : undefined);
    if (problem) return setErr(problem.message);
    useStore.getState().commit(() => next);
    onDone();
  };

  return (
    <div className="mt-2 grid gap-2 rounded-[8px] border border-border bg-surface-2/60 p-2.5">
      <div className="flex flex-wrap gap-1">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            onClick={() => {
              setKind(k.kind);
              setErr(undefined);
              setValue("");
            }}
            className={cn("h-6 rounded-[4px] border px-2 text-[11px] font-medium", kind === k.kind ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-muted hover:text-foreground")}
          >
            {k.label}
          </button>
        ))}
      </div>
      <p className="m-0 text-[11.5px] leading-snug text-muted">{def.hint}</p>
      {kind === "latency" && (
        <div className="grid grid-cols-2 gap-1.5">
          <Select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From">
            {sources.length === 0 && <option value="">No source yet</option>}
            {sources.map((c) => (
              <option key={c.id} value={c.id}>
                From {c.label}
              </option>
            ))}
          </Select>
          <Select value={to} onChange={(e) => setTo(e.target.value)} aria-label="To">
            {others.map((c) => (
              <option key={c.id} value={c.id}>
                To {c.label}
              </option>
            ))}
          </Select>
        </div>
      )}
      {kind === "freshness" && (
        <Select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Component">
          {others.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
      )}
      {kind !== "data_loss" && <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} placeholder={kind === "cost" ? `Amount in ${cur} per month, e.g. 5000` : kind === "latency" ? "Within, e.g. 2s" : "At most, e.g. 15m"} />}
      {err && <div className="text-[11.5px] leading-snug text-bad">{err}</div>}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" onClick={save}>
          Add SLO
        </Button>
      </div>
    </div>
  );
}

/** The design's goals (SLOs): status at peak, add and remove without touching YAML. */
export function Goals() {
  const spec = useStore((s) => s.spec);
  const analysis = useStore((s) => s.analysis);
  const sim = useStore((s) => s.sim);
  const [adding, setAdding] = useState(false);
  const names = Object.keys(spec.slos ?? {});
  const result = (n: string) => sim?.slos.find((x) => x.name === n) ?? analysis?.peak.slos.find((x) => x.name === n);
  return (
    <>
      <div className="eyebrow mt-5 mb-2 flex items-center gap-1.5">
        SLOs <InfoTip term="goals" />
        <Button variant="ghost" size="sm" className="ml-auto h-6 px-1.5 text-[11px] tracking-normal normal-case" onClick={() => setAdding((a) => !a)} disabled={!analysis}>
          <Plus size={12} /> Add SLO
        </Button>
      </div>
      {names.length === 0 && !adding && <p className="m-0 text-[12px] leading-relaxed text-muted">No SLOs yet. SLOs turn the analysis into pass/fail: latency p99, freshness, zero data loss, cost budget.</p>}
      <div className="grid gap-1">
        {names.map((n) => {
          const r = result(n);
          const slo = spec.slos![n];
          return (
            <div key={n} className="group flex gap-2 rounded-[6px] px-1 py-1 hover:bg-surface-2/70">
              {!r ? <CircleDashed size={15} className="mt-px shrink-0 text-subtle" /> : r.pass ? <CircleCheck size={15} className="mt-px shrink-0 text-ok" /> : <CircleX size={15} className="mt-px shrink-0 text-bad" />}
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-medium">{slo.description ?? humanize(n)}</div>
                <div className="text-[11px] leading-snug text-muted">{r ? `${sim ? "Simulated" : "Estimate"}: ${r.detail}` : "Not evaluated yet"}</div>
              </div>
              <button
                className="mt-px flex size-5 shrink-0 items-center justify-center rounded-[4px] text-subtle opacity-0 group-hover:opacity-100 hover:text-bad focus:opacity-100"
                onClick={() =>
                  useStore.getState().commit((s) => {
                    const slos = { ...(s.slos ?? {}) };
                    delete slos[n];
                    return { ...s, slos: Object.keys(slos).length ? slos : undefined };
                  })
                }
                aria-label={`Remove SLO ${n}`}
                title="Remove SLO"
              >
                <Trash2 size={12} />
              </button>
            </div>
          );
        })}
      </div>
      {adding && <AddGoal onDone={() => setAdding(false)} />}
    </>
  );
}
