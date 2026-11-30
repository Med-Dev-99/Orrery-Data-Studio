import { parseDocument, stringify } from "yaml";
import { resolveArchitecture, type ResolveResult } from "./resolve";
import type { ArchitectureSpec, Issue } from "./types";

export interface ParseYamlResult extends ResolveResult {
  spec?: ArchitectureSpec;
}

/** Parses YAML text into a resolved architecture, reporting YAML syntax errors with line numbers. */
export function parseArchitectureYaml(text: string): ParseYamlResult {
  const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    const issues: Issue[] = doc.errors.map((e) => ({
      severity: "error",
      path: e.linePos ? `line ${e.linePos[0].line}:${e.linePos[0].col}` : "(yaml)",
      message: e.message.split("\n")[0],
    }));
    return { issues };
  }
  const obj = doc.toJS({ maxAliasCount: 100 }) as unknown;
  const r = resolveArchitecture(obj);
  return { ...r, spec: r.arch?.spec ?? (obj as ArchitectureSpec) };
}

/** Serialises a spec object to YAML in a stable, readable layout. */
export function stringifyArchitecture(spec: ArchitectureSpec): string {
  const ordered: Record<string, unknown> = {};
  const keys: Array<keyof ArchitectureSpec> = ["version", "name", "description", "owner", "settings", "components", "flows", "slos", "scenarios", "layout", "notes"];
  for (const k of keys) if (spec[k] !== undefined) ordered[k] = spec[k];
  return stringify(ordered, { lineWidth: 120, indent: 2, defaultStringType: "PLAIN", defaultKeyType: "PLAIN" });
}

export function cloneSpec(spec: ArchitectureSpec): ArchitectureSpec {
  return JSON.parse(JSON.stringify(spec)) as ArchitectureSpec;
}
