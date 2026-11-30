import type { ArchitectureSpec } from "@preflight/core";

/**
 * The user's designs, kept in this browser (localStorage). Nothing is uploaded: a design leaves the machine only
 * when the user copies a share link or downloads it.
 */
export interface SavedDesign {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  spec: ArchitectureSpec;
}

const KEY = "preflight-designs-v1";
const CURRENT = "preflight-current-design";

function read(): SavedDesign[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as SavedDesign[]) : [];
    return Array.isArray(list) ? list.filter((d) => d && typeof d.id === "string" && d.spec && typeof d.spec === "object") : [];
  } catch {
    return [];
  }
}

function write(list: SavedDesign[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function listDesigns(): SavedDesign[] {
  return read().sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getDesign(id: string): SavedDesign | undefined {
  return read().find((d) => d.id === id);
}

/** Inserts or updates a design. Returns false when storage is unavailable or full. */
export function putDesign(d: SavedDesign): boolean {
  const list = read();
  const i = list.findIndex((x) => x.id === d.id);
  if (i >= 0) list[i] = d;
  else list.push(d);
  return write(list);
}

export function removeDesign(id: string): void {
  write(read().filter((d) => d.id !== id));
  if (getCurrentId() === id) setCurrentId(undefined);
}

export function getCurrentId(): string | undefined {
  try {
    return localStorage.getItem(CURRENT) ?? undefined;
  } catch {
    return undefined;
  }
}

export function setCurrentId(id: string | undefined): void {
  try {
    if (id) localStorage.setItem(CURRENT, id);
    else localStorage.removeItem(CURRENT);
  } catch {
    /* private mode */
  }
}

export function newDesignId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(ms).toLocaleDateString();
}

/** Small "tour seen" style flags. */
export function getFlag(name: string): boolean {
  try {
    return localStorage.getItem(`preflight-flag-${name}`) === "1";
  } catch {
    return true; // no storage: don't nag every load
  }
}

export function setFlag(name: string, on = true): void {
  try {
    if (on) localStorage.setItem(`preflight-flag-${name}`, "1");
    else localStorage.removeItem(`preflight-flag-${name}`);
  } catch {
    /* private mode */
  }
}
