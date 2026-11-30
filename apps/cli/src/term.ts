/** Minimal Markdown → ANSI renderer so CLI output, MCP results and PR comments share one formatter. */

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const esc = (code: string) => (s: string) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : s);
export const c = {
  bold: esc("1"),
  dim: esc("2"),
  red: esc("31"),
  green: esc("32"),
  yellow: esc("33"),
  blue: esc("34"),
  magenta: esc("35"),
  cyan: esc("36"),
};

// East-Asian/emoji width approximation for table alignment.
function width(s: string): number {
  // eslint-disable-next-line no-control-regex
  const plain = s.replace(/\x1b\[[0-9;]*m/g, "");
  let w = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0xfe0f || (cp >= 0x300 && cp <= 0x36f)) continue;
    w += cp > 0x2500 && (cp >= 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf) || cp === 0x2b50 || cp === 0x2705 || cp === 0x274c) ? 2 : 1;
  }
  return w;
}

function inline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, (_, x) => c.bold(x))
    .replace(/`([^`]+)`/g, (_, x) => c.cyan(x))
    .replace(/~~([^~]+)~~/g, (_, x) => c.dim(x))
    .replace(/_\(([^)]*)\)_/g, (_, x) => c.dim(`(${x})`))
    .replace(/<\/?(details|summary|sub)>/g, "");
}

export function renderMarkdown(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().slice(1, -1).split("|").map((x) => x.trim());
        if (!cells.every((x) => /^:?-{2,}:?$/.test(x))) rows.push(cells.map(inline));
        i++;
      }
      i--;
      const cols = Math.max(...rows.map((r) => r.length));
      const widths = Array.from({ length: cols }, (_, k) => Math.max(...rows.map((r) => width(r[k] ?? ""))));
      rows.forEach((r, ri) => {
        const cells = widths.map((wd, k) => (r[k] ?? "") + " ".repeat(Math.max(0, wd - width(r[k] ?? ""))));
        out.push("  " + (ri === 0 ? c.bold(cells.join("  ")) : cells.join("  ")));
        if (ri === 0) out.push("  " + c.dim(widths.map((wd) => "─".repeat(wd)).join("  ")));
      });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push("");
      out.push(h[1].length <= 2 ? c.bold(c.magenta(inline(h[2]))) : c.bold(inline(h[2])));
      continue;
    }
    if (/^>\s?/.test(line)) {
      out.push(c.yellow("│ ") + inline(line.replace(/^>\s?/, "")));
      continue;
    }
    if (/^```/.test(line)) {
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        out.push(c.dim("  " + lines[i]));
        i++;
      }
      continue;
    }
    out.push(inline(line.replace(/^(\s*)- /, "$1• ")));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function print(md: string): void {
  process.stdout.write(renderMarkdown(md) + "\n");
}

export function printJson(v: unknown): void {
  process.stdout.write(JSON.stringify(v, (_k, x) => (x instanceof Map ? Object.fromEntries(x) : x === Infinity ? "Infinity" : x), 2) + "\n");
}

export function error(msg: string): void {
  process.stderr.write(`${c.red("error")} ${msg}\n`);
}

export function info(msg: string): void {
  process.stderr.write(`${c.dim(msg)}\n`);
}

/** Single-line progress bar on stderr. */
export function progress(done: number, total: number, label: string): void {
  if (!process.stderr.isTTY) return;
  const w = 24;
  const filled = Math.round((done / total) * w);
  process.stderr.write(`\r${c.dim(label)} [${"█".repeat(filled)}${"░".repeat(w - filled)}] ${done}/${total}${done === total ? "\n" : ""}`);
}
