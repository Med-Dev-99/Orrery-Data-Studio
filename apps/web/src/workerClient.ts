import type { WorkerRequest, WorkerResponse } from "./engine.worker";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; onProgress?: (d: number, t: number) => void };

let worker: Worker | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const m = ev.data;
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === "progress") p.onProgress?.(m.done, m.total);
      else {
        pending.delete(m.id);
        if (m.type === "result") p.resolve(fixInfinity(m.result));
        else p.reject(new Error(m.message));
      }
    };
  }
  return worker;
}

/** Restores ±Infinity, which structured cloning through JSON turned into ±1e308. */
function fixInfinity<T>(v: T): T {
  return JSON.parse(JSON.stringify(v), (_k, x) => (x === 1e308 ? Infinity : x === -1e308 ? -Infinity : x)) as T;
}

type Body<K extends WorkerRequest["kind"]> = Omit<Extract<WorkerRequest, { kind: K }>, "id">;

export function runInWorker<T>(req: Body<"simulate"> | Body<"montecarlo"> | Body<"optimize">, onProgress?: (d: number, t: number) => void): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    getWorker().postMessage({ ...req, id });
  });
}
