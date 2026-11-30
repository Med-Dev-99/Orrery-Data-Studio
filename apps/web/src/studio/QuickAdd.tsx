import { useEffect, useMemo, useRef, useState } from "react";
import { Command } from "cmdk";
import { Search } from "lucide-react";
import { libraryItems, type LibraryItem } from "../Palette";
import { ProductTile } from "../icons";
import { useStore } from "../store";
import { Kbd } from "../components/ui";

/** Good first picks, shown before the user types. Generic blocks first so beginners aren't forced to pick a vendor. */
export const POPULAR = ["source.events", "ingest.gateway", "apache.kafka", "compute.k8s_service", "aws.rds_postgres", "aws.s3", "dbt.core", "snowflake.standard", "clickhouse.cloud", "metabase", "apache.airflow", "hetzner.cloud_cx"];

const W = 360;

/** Matches every word anywhere, then ranks: title starts with the query, title contains it, vendor, the rest. */
export function rank(items: LibraryItem[], needle: string): LibraryItem[] {
  const words = needle.split(/\s+/).filter(Boolean);
  const score = (it: LibraryItem) => {
    const t = it.title.toLowerCase();
    let sc = 0;
    if (t.startsWith(needle)) sc += 8;
    if (words.every((w) => t.includes(w))) sc += 4;
    if (it.preset && words.every((w) => it.preset!.vendor.toLowerCase().includes(w))) sc += 2;
    if (!it.preset) sc += 1; // generic blocks break ties: they fit any vendor
    return sc;
  };
  return items
    .filter((it) => words.every((w) => it.haystack.includes(w)))
    .map((it) => [it, score(it)] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([it]) => it);
}

/** Search-and-add popover anchored at the pointer (double-click on the canvas, or a connection dropped in empty space). */
export function QuickAdd({ onPick, bounds }: { onPick: (it: LibraryItem) => void; bounds: { width: number; height: number } }) {
  const q = useStore((s) => s.quickAdd);
  const arch = useStore((s) => s.arch);
  const [text, setText] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const items = useMemo(libraryItems, []);
  const fromLabel = q?.from ? arch?.byId.get(q.from.id)?.label : undefined;
  // Continuing a connection: only things that can receive data.
  const pool = useMemo(() => (q?.from ? items.filter((it) => it.type.kind !== "source" && it.type.kind !== "pool") : items), [items, q?.from]);
  const popular = useMemo(() => POPULAR.map((r) => pool.find((i) => i.ref === r)).filter((x): x is LibraryItem => !!x), [pool]);
  const needle = text.trim().toLowerCase();
  const results = useMemo(() => (needle ? rank(pool, needle).slice(0, 60) : popular), [needle, pool, popular]);

  useEffect(() => {
    setText("");
  }, [q]);

  useEffect(() => {
    if (!q) return;
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) useStore.getState().openQuickAdd(undefined);
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [q]);

  if (!q) return null;
  const left = Math.max(8, Math.min(q.screen.x, bounds.width - W - 8));
  const top = Math.max(8, Math.min(q.screen.y, bounds.height - 380));
  return (
    <div ref={ref} className="animate-fade-up absolute z-30 overflow-hidden rounded-[8px] border border-border bg-surface shadow-pop" style={{ left, top, width: W }}>
      <Command shouldFilter={false} loop onKeyDown={(e) => e.key === "Escape" && useStore.getState().openQuickAdd(undefined)}>
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search size={14} className="text-subtle" />
          <Command.Input autoFocus value={text} onValueChange={setText} placeholder={fromLabel ? `Send ${fromLabel}'s data to…` : "Add a component: Kafka, Postgres, S3…"} className="h-10 flex-1 bg-transparent text-[13px] outline-none placeholder:text-subtle" />
          <Kbd>Esc</Kbd>
        </div>
        <Command.List className="max-h-80 overflow-y-auto p-1">
          {results.length === 0 && <div className="px-3 py-6 text-center text-[12px] text-muted">Nothing matches “{text}”. Try what it does: queue, database, warehouse.</div>}
          <Command.Group heading={needle ? `${results.length === 60 ? "Top 60" : results.length} matches` : fromLabel ? "Common next steps" : "Popular starting points"}>
            {results.map((it) => (
              <Command.Item key={it.ref} value={it.ref} onSelect={() => onPick(it)} className="flex cursor-pointer items-center gap-2.5 rounded-[5px] px-2 py-1.5 text-[12.5px]">
                <ProductTile preset={it.preset} type={it.type} size={22} />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{it.title}</span>
                  <span className="truncate text-[11px] text-subtle">{it.subtitle}</span>
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        </Command.List>
        <div className="border-t border-border bg-surface-2/60 px-3 py-1.5 text-[11px] text-subtle">↑↓ to choose · Enter to add{fromLabel ? ` and connect from ${fromLabel}` : ""}</div>
      </Command>
    </div>
  );
}
