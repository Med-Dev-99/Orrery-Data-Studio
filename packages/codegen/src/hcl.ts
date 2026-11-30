/** Tiny HCL writer: building blocks as data guarantees syntactically valid Terraform. */

export type HclValue = string | number | boolean | null | HclValue[] | { [k: string]: HclValue } | HclRaw;

export class HclRaw {
  constructor(public readonly expr: string) {}
}

/** A raw expression (references, functions): raw("var.subnet_ids"). */
export const raw = (expr: string) => new HclRaw(expr);

export interface HclBlock {
  type: string;
  labels: string[];
  attrs: Array<[string, HclValue]>;
  blocks: HclBlock[];
  comment?: string;
}

export function block(type: string, labels: string[], attrs: Record<string, HclValue | undefined> = {}, blocks: HclBlock[] = [], comment?: string): HclBlock {
  return { type, labels, attrs: Object.entries(attrs).filter(([, v]) => v !== undefined) as Array<[string, HclValue]>, blocks, comment };
}

function value(v: HclValue, indent: string): string {
  if (v instanceof HclRaw) return v.expr;
  if (v === null) return "null";
  if (typeof v === "string") return JSON.stringify(v).replace(/\$\{/g, "$${");
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `[${v.map((x) => value(x, indent)).join(", ")}]`;
  const inner = indent + "  ";
  const entries = Object.entries(v).map(([k, x]) => [/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k) ? k : JSON.stringify(k), x] as [string, HclValue]);
  if (entries.length === 0) return "{}";
  return `{\n${alignLines(entries, inner).join("\n")}\n${indent}}`;
}

/** terraform fmt alignment: consecutive single-line attributes share a column; multi-line values break the group. */
function alignLines(entries: Array<[string, HclValue]>, indent: string): string[] {
  const rendered = entries.map(([k, x]) => [k, value(x, indent)] as [string, string]);
  const out: string[] = [];
  let i = 0;
  while (i < rendered.length) {
    if (rendered[i][1].includes("\n")) {
      out.push(`${indent}${rendered[i][0]} = ${rendered[i][1]}`);
      i++;
      continue;
    }
    let j = i;
    while (j < rendered.length && !rendered[j][1].includes("\n")) j++;
    const width = Math.max(...rendered.slice(i, j).map(([k]) => k.length));
    for (let k = i; k < j; k++) out.push(`${indent}${rendered[k][0].padEnd(width)} = ${rendered[k][1]}`);
    i = j;
  }
  return out;
}

export function render(b: HclBlock, indent = ""): string {
  const lines: string[] = [];
  if (b.comment) for (const c of b.comment.split("\n")) lines.push(`${indent}# ${c}`);
  const labels = b.labels.map((l) => JSON.stringify(l)).join(" ");
  lines.push(`${indent}${b.type}${labels ? " " + labels : ""} {`);
  const inner = indent + "  ";
  lines.push(...alignLines(b.attrs, inner));
  for (const child of b.blocks) {
    if (b.attrs.length || lines.length > 1) lines.push("");
    lines.push(render(child, inner));
  }
  lines.push(`${indent}}`);
  return lines.join("\n");
}

export function renderAll(blocks: HclBlock[]): string {
  return blocks.map((b) => render(b)).join("\n\n") + "\n";
}

/** Terraform-safe identifier. */
export function tfName(id: string): string {
  const s = id.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(s) ? s : `c_${s}`;
}
