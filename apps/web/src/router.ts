import { createElement, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

/** Minimal client-side routing: "/" is the landing page, "/studio" the app. The servers fall back to index.html. */
const EVENT = "preflight:navigate";

function subscribe(l: () => void) {
  window.addEventListener("popstate", l);
  window.addEventListener(EVENT, l);
  return () => {
    window.removeEventListener("popstate", l);
    window.removeEventListener(EVENT, l);
  };
}

export function useLocation(): string {
  return useSyncExternalStore(subscribe, () => location.pathname + location.search + location.hash);
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  window.dispatchEvent(new Event(EVENT));
  if (!to.includes("#")) window.scrollTo(0, 0);
}

/** An <a> that navigates without a reload (modifier clicks still open a new tab). */
export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return createElement("a", {
    href,
    ...rest,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || rest.target === "_blank") return;
      if (href.startsWith("#")) return;
      e.preventDefault();
      navigate(href);
    },
  });
}
