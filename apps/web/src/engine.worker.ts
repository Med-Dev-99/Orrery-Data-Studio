/// <reference lib="webworker" />
import { monteCarlo, optimize, resolveArchitecture, simulate, type ArchitectureSpec } from "@preflight/core";

export type WorkerRequest =
  | { id: number; kind: "simulate"; spec: ArchitectureSpec; scenario: string; seed?: number }
  | { id: number; kind: "montecarlo"; spec: ArchitectureSpec; scenario: string; runs: number }
  | { id: number; kind: "optimize"; spec: ArchitectureSpec; scenario: string; headroom?: number; verifyRuns?: number };

export type WorkerResponse =
  | { id: number; type: "progress"; done: number; total: number }
  | { id: number; type: "result"; result: unknown }
  | { id: number; type: "error"; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const post = (m: WorkerResponse) => ctx.postMessage(JSON.parse(JSON.stringify(m, (_k, v) => (v === Infinity ? 1e308 : v === -Infinity ? -1e308 : v))));
  try {
    if (req.kind === "optimize") {
      post({ id: req.id, type: "result", result: optimize(req.spec, { scenario: req.scenario, headroom: req.headroom, verifyRuns: req.verifyRuns ?? 6 }) });
      return;
    }
    const r = resolveArchitecture(req.spec);
    if (!r.arch) throw new Error(r.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`).join("\n"));
    if (req.kind === "simulate") {
      post({ id: req.id, type: "result", result: simulate(r.arch, { scenario: req.scenario, seed: req.seed, maxSeriesPoints: 360 }) });
    } else {
      const res = monteCarlo(r.arch, { scenario: req.scenario, runs: req.runs, onProgress: (done, total) => post({ id: req.id, type: "progress", done, total }) });
      post({ id: req.id, type: "result", result: res });
    }
  } catch (e) {
    post({ id: req.id, type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
