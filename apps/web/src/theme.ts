import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";
const KEY = "preflight-theme";
const listeners = new Set<() => void>();

function systemTheme(): Theme {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function stored(): Theme | undefined {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "light" ? v : undefined;
  } catch {
    return undefined;
  }
}

let current: Theme = stored() ?? systemTheme();
document.documentElement.dataset.theme = current;

// Follow the OS until the user picks a theme explicitly.
try {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (!stored()) setTheme(systemTheme(), false);
  });
} catch {
  /* old browsers */
}

export function getTheme(): Theme {
  return current;
}

export function setTheme(t: Theme, persist = true): void {
  current = t;
  document.documentElement.dataset.theme = t;
  if (persist) {
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* private mode */
    }
  }
  listeners.forEach((l) => l());
}

export function toggleTheme(): void {
  setTheme(current === "dark" ? "light" : "dark");
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
