import { useEffect, useMemo, useState } from "react";
import { FileCode, FileDown, Folder, Hammer, Sparkles, Upload } from "lucide-react";
import JSZip from "jszip";
import { toast } from "sonner";
import { parseArchitectureYaml, type ArchitectureSpec } from "@preflight/core";
import { generate, TARGET_DESCRIPTIONS, TARGETS, type Target } from "@preflight/codegen";
import { detectFormat, importDbt, importOpenLineage, importTerraformState, parseOpenLineage } from "@preflight/importers";
import { useStore } from "../store";
import { download } from "../ui";
import { Badge, Button, Card, CardTitle, cn, Empty, Select, Tip } from "../components/ui";

export function ImportPanel({ onLoaded }: { onLoaded?: () => void }) {
  const [over, setOver] = useState(false);
  const [msg, setMsg] = useState<string>("");
  const [runResults, setRunResults] = useState<string | undefined>();
  const [manifest, setManifest] = useState<string | undefined>();
  const st = useStore.getState();
  /** An import always becomes a new design, so it never overwrites the one that is open. */
  const load = (spec: ArchitectureSpec, summary: string, warnings: string[]) => {
    st.newDesign({ spec: { ...spec, layout: undefined } });
    setMsg(`${summary}${warnings.length ? `\nWarning: ${warnings.join("\nWarning: ")}` : ""}`);
    toast.success("Imported as a new design", { description: warnings.length ? `${summary} (${warnings.length} warning${warnings.length === 1 ? "" : "s"})` : summary });
    onLoaded?.();
  };
  const handle = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) {
      const text = await f.text();
      if (/\.ya?ml$/i.test(f.name)) {
        const r = parseArchitectureYaml(text);
        if (r.spec && r.arch) {
          st.newDesign({ spec: r.spec });
          toast.success(`Opened ${f.name}`);
          onLoaded?.();
        }
        else setMsg(r.issues.map((i) => `${i.path}: ${i.message}`).join("\n"));
        continue;
      }
      const kind = detectFormat(text);
      if (kind === "dbt-manifest") setManifest(text);
      else if (kind === "dbt-run-results") setRunResults(text);
      else if (kind === "terraform-state") {
        const r = importTerraformState(JSON.parse(text));
        load(r.spec, r.summary, r.warnings);
      } else if (kind === "openlineage") {
        const r = importOpenLineage(parseOpenLineage(text));
        load(r.spec, r.summary, r.warnings);
      } else setMsg(`Could not recognise ${f.name}. Expected a Preflight .yaml, a dbt manifest.json (and optionally run_results.json), a terraform.tfstate, or OpenLineage events (.jsonl).`);
    }
  };
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <label
        className={cn("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[8px] border-2 border-dashed px-6 py-8 text-center transition-colors", over ? "border-accent bg-accent-soft" : "border-border-strong bg-surface hover:border-foreground/40")}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void handle(e.dataTransfer.files);
        }}
      >
        <Upload size={24} strokeWidth={1.5} className="text-subtle" />
        <b className="text-[13px]">Drop files here, or click to choose</b>
        <div className="text-[12px] text-muted">
          dbt <code>manifest.json</code> (+ <code>run_results.json</code> for measured durations) · <code>terraform.tfstate</code> · OpenLineage <code>.jsonl</code> · a Preflight <code>.yaml</code>
        </div>
        <input type="file" multiple className="sr-only" onChange={(e) => void handle(e.target.files)} />
      </label>
      <Card>
        <CardTitle>dbt</CardTitle>
        <div className="flex gap-2 text-[12px] text-muted">
          <Badge tone={manifest ? "ok" : "neutral"}>manifest {manifest ? "loaded" : "–"}</Badge>
          <Badge tone={runResults ? "ok" : "neutral"}>run_results {runResults ? "loaded" : "optional"}</Badge>
        </div>
        <Button
          variant="primary"
          size="sm"
          className="mt-2"
          disabled={!manifest}
          onClick={() => {
            const r = importDbt(JSON.parse(manifest!), runResults ? JSON.parse(runResults) : undefined, { deadline: "06:00" });
            load(r.spec, r.summary, r.warnings);
          }}
        >
          Build the design from dbt
        </Button>
        <pre className="mt-3 max-h-40 overflow-auto rounded-md bg-surface-2 p-2.5 text-[11.5px] whitespace-pre-wrap text-muted">{msg || "Everything runs in your browser: files never leave this machine. For dbt, add manifest.json first; run_results.json is optional and gives measured model durations."}</pre>
      </Card>
    </div>
  );
}

interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  file: boolean;
}

function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [], file: false };
  for (const p of [...paths].sort()) {
    let cur = root;
    const parts = p.split("/");
    parts.forEach((part, i) => {
      const file = i === parts.length - 1;
      let next = cur.children.find((c) => c.name === part && c.file === file);
      if (!next) {
        next = { name: part, path: parts.slice(0, i + 1).join("/"), children: [], file };
        cur.children.push(next);
      }
      cur = next;
    });
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => Number(a.file) - Number(b.file) || a.name.localeCompare(b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

function Tree({ nodes, active, onPick, depth = 0 }: { nodes: TreeNode[]; active: string; onPick: (p: string) => void; depth?: number }) {
  return (
    <>
      {nodes.map((n) =>
        n.file ? (
          <button key={n.path} onClick={() => onPick(n.path)} className={cn("flex w-full items-center gap-1.5 truncate rounded px-1.5 py-0.5 text-left text-[11.5px]", n.path === active ? "bg-primary-soft text-foreground font-medium" : "text-muted hover:bg-surface-2 hover:text-foreground")} style={{ paddingLeft: 6 + depth * 12 }}>
            <FileCode size={12} className="shrink-0" />
            <span className="truncate">{n.name}</span>
          </button>
        ) : (
          <div key={n.path}>
            <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-[11.5px] font-medium text-foreground" style={{ paddingLeft: 6 + depth * 12 }}>
              <Folder size={12} className="shrink-0 text-subtle" />
              {n.name}
            </div>
            <Tree nodes={n.children} active={active} onPick={onPick} depth={depth + 1} />
          </div>
        ),
      )}
    </>
  );
}

export function ExportPanel() {
  const arch = useStore((s) => s.arch);
  const sim = useStore((s) => s.sim);
  const preset = useStore((s) => s.exportTargets);
  const hasServers = useStore((s) => (s.analysis?.hosting.servers.length ?? 0) > 0);
  const [targets, setTargets] = useState<Target[]>(hasServers ? ["selfhost", "alerts", "runbooks", "adr"] : ["terraform", "compose", "kafka", "alerts", "runbooks", "adr"]);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string>("");
  const tree = useMemo(() => buildTree(Object.keys(files)), [files]);
  const run = (list = targets) => {
    if (!arch) return;
    const b = generate(arch, list, { sim });
    setFiles(b.files);
    setActive(Object.keys(b.files).find((p) => p.endsWith("README.md") && p.includes("selfhost")) ?? Object.keys(b.files).find((p) => p.endsWith("main.tf")) ?? Object.keys(b.files)[0]);
    toast.success(`Generated ${Object.keys(b.files).length} files`);
  };
  useEffect(() => {
    if (!preset?.length) return;
    const list = preset.filter((t): t is Target => (TARGETS as readonly string[]).includes(t));
    setTargets(list);
    useStore.setState({ exportTargets: undefined });
    run(list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset]);
  if (!arch) return <Empty>The design has errors. See the YAML tab for details.</Empty>;
  const zip = async () => {
    const z = new JSZip();
    for (const [p, c] of Object.entries(files)) z.file(p, c, { unixPermissions: p.endsWith(".sh") ? "755" : "644" });
    download(`${arch.name}-preflight.zip`, await z.generateAsync({ type: "blob", platform: "UNIX" }));
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {TARGETS.map((t) => (
          <Tip key={t} content={TARGET_DESCRIPTIONS[t]}>
            <button
              onClick={() => setTargets(targets.includes(t) ? targets.filter((x) => x !== t) : [...targets, t])}
              className={cn("h-7 rounded-[5px] border px-2.5 text-[12px] font-medium transition-colors", targets.includes(t) ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted hover:bg-surface-2")}
            >
              {t}
            </button>
          </Tip>
        ))}
        <Button variant="primary" className="ml-1" onClick={() => run()}>
          <Hammer size={14} /> Generate
        </Button>
        {Object.keys(files).length > 0 && (
          <Button onClick={() => void zip()}>
            <FileDown size={14} /> Download .zip ({Object.keys(files).length} files)
          </Button>
        )}
      </div>
      {Object.keys(files).length === 0 ? (
        <Empty>
          Code sized from the simulation: Terraform for clouds, a <b className="text-foreground">self-host bundle</b> for your servers (per-server Docker Compose with limits and healthchecks, Caddy/NGINX, restic backups with systemd timers, Prometheus alerts, Ansible, cloud-init, Hetzner/DigitalOcean/Linode Terraform, runbook), Kafka topics, dbt, Airflow/Dagster, alerts, runbooks and an ADR.
        </Empty>
      ) : (
        <div className="grid h-[250px] grid-cols-[260px_1fr] gap-3">
          <div className="overflow-y-auto rounded-lg border border-border bg-surface p-1.5">
            <Tree nodes={tree} active={active} onPick={setActive} />
          </div>
          <pre className="overflow-auto rounded-lg border border-border bg-input p-3 text-[11.5px] leading-relaxed">{files[active]}</pre>
        </div>
      )}
    </div>
  );
}

interface AgentEvent {
  type: string;
  text?: string;
  name?: string;
  summary?: string;
  ok?: boolean;
  message?: string;
  result?: { candidates: Array<{ name: string; summary: string; specYaml: string; monthlyCost: number; costRange?: [number, number]; maxRho: number; sloPassRates: Record<string, number>; reviewScore: number }>; recommended: string; adr: string; iterations: number; usage: { inputTokens: number; outputTokens: number } };
}

export function ArchitectPanel() {
  const [req, setReq] = useState(
    "Mobile payments app: ~15k events/s on average, 3x peaks on Black Friday evenings. Fraud alerts within 2 s (p99). Daily finance report by 06:00. Personal data of EU customers must stay in the EU. AWS preferred. Budget ≤ €20k/month.",
  );
  const [effort, setEffort] = useState("high");
  const [log, setLog] = useState<AgentEvent[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AgentEvent["result"]>();
  const st = useStore.getState();
  const start = async () => {
    setBusy(true);
    setLog([]);
    setText("");
    setResult(undefined);
    try {
      const res = await fetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requirements: req, effort, runs: 10 }) });
      if (!res.ok || !res.body) throw new Error(res.status === 404 ? "The AI architect needs the Preflight server: run `npm run serve` (with ANTHROPIC_API_KEY set) and open the studio from it." : `HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const p of parts) {
          const line = p.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6)) as AgentEvent;
          if (ev.type === "text") setText((t) => t + ev.text);
          else if (ev.type === "done") setResult(ev.result);
          else if (ev.type !== "turn") setLog((l) => [...l, ev]);
        }
      }
    } catch (e) {
      setLog((l) => [...l, { type: "error", message: (e as Error).message }]);
    }
    setBusy(false);
  };
  const examples = [
    "Small B2B SaaS, 200 req/s peak, Postgres + Redis, self-hosted on Hetzner for under €150/month, nightly offsite backups, 99.9% availability.",
    "Product analytics: 2k events/s into ClickHouse, dashboards within a minute, self-hosted on two dedicated servers, EU only.",
  ];
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_1.2fr]">
      <div className="grid content-start gap-2">
        <textarea className="h-32 w-full resize-none rounded-lg border border-border bg-input p-3 text-[12.5px] leading-relaxed focus-ring" value={req} onChange={(e) => setReq(e.target.value)} aria-label="Requirements" />
        <div className="flex flex-wrap gap-1">
          {examples.map((e) => (
            <button key={e} onClick={() => setReq(e)} className="max-w-full truncate rounded-md border border-border px-2 py-0.5 text-left text-[11px] text-muted hover:bg-surface-2">
              {e}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={busy || !req.trim()} onClick={() => void start()}>
            {busy ? <span className="spinner" /> : <Sparkles size={14} />} Design &amp; prove it
          </Button>
          <Select className="w-28" value={effort} onChange={(e) => setEffort(e.target.value)} aria-label="Reasoning effort">
            {["medium", "high", "xhigh"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </Select>
          <span className="text-[11.5px] text-muted">Claude drafts 2–3 candidates and verifies every claim with this simulator.</span>
        </div>
        <div className="max-h-28 overflow-y-auto rounded-md bg-surface-2 p-2 font-mono text-[11px]">
          {log.length === 0 && <span className="text-subtle">Tool calls appear here.</span>}
          {log.map((e, i) => (
            <div key={i} className={e.type === "tool_call" ? "text-foreground" : e.type === "error" || (e.type === "tool_result" && !e.ok) ? "text-bad" : "text-muted"}>
              {e.type === "tool_call" ? `> ${e.summary}` : e.type === "tool_result" ? `  ${e.summary}` : e.message}
            </div>
          ))}
        </div>
      </div>
      <div>
        {result ? (
          <div className="grid gap-2">
            {result.candidates.map((c) => (
              <Card key={c.name} className={c.name === result.recommended ? "border-primary/50" : undefined}>
                <div className="flex items-center justify-between gap-2">
                  <b className="text-[12.5px]">
                    {c.name} {c.name === result.recommended ? <Badge tone="primary">Recommended</Badge> : null}
                  </b>
                  <Button
                    size="sm"
                    onClick={() => {
                      const r = parseArchitectureYaml(c.specYaml);
                      if (!r.spec) return toast.error("This candidate's YAML did not parse");
                      st.newDesign({ spec: r.spec, name: r.spec.name || c.name });
                      toast.success(`Opened ${c.name} as a new design`);
                    }}
                  >
                    Open as a design
                  </Button>
                </div>
                <div className="mt-1 text-[12px] text-muted">{c.summary}</div>
                <div className="mt-1 text-[11.5px]">
                  cost p50 <b>{Math.round(c.monthlyCost).toLocaleString()}</b>/month · peak {Math.round(c.maxRho * 100)}% · review {c.reviewScore} · SLOs{" "}
                  {Object.entries(c.sloPassRates)
                    .map(([k, v]) => `${k} ${Math.round(v * 100)}%`)
                    .join(", ")}
                </div>
              </Card>
            ))}
            <Button size="sm" onClick={() => download("ADR.md", result.adr, "text/markdown")}>
              <FileDown size={13} /> ADR.md
            </Button>
          </div>
        ) : (
          <div className="h-full min-h-32 rounded-lg border border-border bg-surface p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted">{text || "The agent's reasoning and the verified candidates appear here."}</div>
        )}
      </div>
    </div>
  );
}
