import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { REPO_ROOT } from "./main";
import { c } from "./term";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".yaml": "text/yaml; charset=utf-8",
  ".woff2": "font/woff2",
};

export interface ServerOptions {
  port: number;
  host: string;
  webDir?: string;
}

function readBody(req: IncomingMessage, limit = 2_000_000): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => {
      size += d.length;
      if (size > limit) {
        fail(new Error("request too large"));
        req.destroy();
      } else chunks.push(d);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Same-origin check: blocks other websites from driving the local API (and spending your API key). */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export async function startServer(opts: ServerOptions): Promise<void> {
  const webDir = resolve(opts.webDir ?? join(REPO_ROOT, "apps/web/dist"));
  const hasWeb = existsSync(join(webDir, "index.html"));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname === "/api/health") {
        json(res, 200, { ok: true, version: "0.1.0", revision: process.env.ORRERY_REVISION ?? "dev", agent: { configured: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN), note: "Uses ANTHROPIC_API_KEY or an `ant auth login` profile." } });
        return;
      }
      if (url.pathname === "/api/agent" && req.method === "POST") {
        if (!sameOrigin(req)) return json(res, 403, { error: "cross-origin request refused" });
        const body = JSON.parse(await readBody(req)) as { requirements?: string; effort?: string; runs?: number };
        if (!body.requirements?.trim()) return json(res, 400, { error: "requirements are required" });
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
        const abort = new AbortController();
        req.on("close", () => abort.abort());
        try {
          const { designArchitecture } = await import("@orrery/agent");
          await designArchitecture(body.requirements, { effort: (body.effort as never) ?? "high", runs: Math.min(30, Math.max(2, body.runs ?? 10)), signal: abort.signal, onEvent: send });
        } catch (e) {
          send({ type: "error", message: e instanceof Error ? e.message : String(e) });
        }
        res.end();
        return;
      }
      if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
      if (!hasWeb) {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("Web studio not built yet. Run: npm run build:web");
        return;
      }
      const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
      let file = resolve(webDir, rel);
      if (!file.startsWith(webDir) || !existsSync(file) || statSync(file).isDirectory()) file = join(webDir, "index.html");
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": file.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable" });
      createReadStream(file).pipe(res);
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  });
  await new Promise<void>((ok) => server.listen(opts.port, opts.host, ok));
  const base = `http://${opts.host}:${opts.port}`;
  process.stderr.write(`${c.bold("Orrery studio")} → ${c.cyan(`${base}/studio`)}  ${c.dim(`(home page: ${base}/)`)}${hasWeb ? "" : c.yellow("  (web app not built: npm run build:web)")}\n`);
}
