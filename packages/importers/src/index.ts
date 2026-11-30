export { importDbt, safeId, type DbtManifest, type DbtRunResults, type DbtImportOptions, type ImportResult } from "./dbt";
export { importTerraformState, type TerraformState } from "./terraform";
export { importOpenLineage, parseOpenLineage, type OpenLineageEvent } from "./openlineage";

/** Detects what a JSON/text blob is (for drag & drop in the UI and `preflight import auto`). */
export function detectFormat(text: string): "dbt-manifest" | "dbt-run-results" | "terraform-state" | "openlineage" | "unknown" {
  const t = text.trim();
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(t);
  if (whole && !Array.isArray(whole) && typeof whole === "object") {
    const j = whole as Record<string, unknown>;
    if (j.nodes && j.metadata) return "dbt-manifest";
    if (Array.isArray(j.results) && j.metadata) return "dbt-run-results";
    if (Array.isArray(j.resources) && typeof j.version === "number") return "terraform-state";
    if (j.eventTime && j.job) return "openlineage";
  }
  if (Array.isArray(whole)) {
    const j = whole as Array<Record<string, unknown>>;
    if (j[0]?.eventTime && j[0]?.job) return "openlineage";
  }
  const line = tryParse(t.split(/\r?\n/)[0]) as Record<string, unknown> | undefined;
  if (line && line.eventTime && line.job) return "openlineage";
  return "unknown";
}
