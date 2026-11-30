/**
 * The product was called Preflight before it became Orrery. Browser storage written under the old name (saved
 * designs, theme, panel layout, tour flags) moves to the new keys once, before any module reads them. Imported first
 * in main.tsx so it runs ahead of theme.ts and designs.ts.
 */
const OLD = "preflight-";
const NEW = "orrery-";

try {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(OLD)) keys.push(k);
  }
  for (const k of keys) {
    const target = NEW + k.slice(OLD.length);
    const v = localStorage.getItem(k);
    if (v !== null && localStorage.getItem(target) === null) localStorage.setItem(target, v);
    localStorage.removeItem(k);
  }
} catch {
  /* storage blocked (private mode, sandbox): nothing to migrate */
}

export {};
