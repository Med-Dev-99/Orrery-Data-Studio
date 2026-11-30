import { FAMILY_LABELS, type Family, type Health } from "@preflight/core";

/** Muted, print-like family colours for generic building blocks (vendor products use their own colour). */
export const FAMILY_COLORS: Record<Family, string> = {
  source: "#2f7fc1",
  ingest: "#6a6fc9",
  stream: "#d0642c",
  compute: "#23917f",
  batch: "#b8546f",
  storage: "#b7862a",
  warehouse: "#3d6fb0",
  orchestrator: "#8a62b8",
  serving: "#c0577f",
  governance: "#3c8f5a",
  hosting: "#6d7280",
  network: "#2b8fa3",
  ops: "#7d7a72",
};

/** Chart series colours, in order of use. The first is the brand accent. */
export const SERIES = ["var(--accent)", "#3b7fc4", "#23917f", "#b8546f", "#8a8577"];

export const HEALTH_COLORS: Record<Health, string> = {
  healthy: "var(--ok)",
  idle: "var(--idle)",
  warning: "var(--warn)",
  saturated: "var(--bad)",
  failed: "var(--down)",
};

export function healthOfRho(rho: number, headroom: number): Health {
  if (!Number.isFinite(rho) || rho >= 1) return "saturated";
  if (rho >= headroom) return "warning";
  if (rho <= 0) return "idle";
  return "healthy";
}

export const familyLabel = (f: Family) => FAMILY_LABELS[f];

export function download(name: string, content: string | Blob, type = "text/plain") {
  const blob = typeof content === "string" ? new Blob([content], { type }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
