import { useMemo, useState } from "react";
import { ChevronRight, Search, X } from "lucide-react";
import { BASE_CATEGORY, CATEGORIES, CLOUD_LABELS, getComponentType, listComponentTypes, listPresets, profileOf, type Cloud, type ComponentType, type Preset } from "@preflight/core";
import { ProductTile } from "./icons";
import { useStore } from "./store";
import { Badge, Button, cn, Kbd, Tip } from "./components/ui";

type CloudFilter = "all" | Cloud;
const FILTERS: Cloud[] = ["aws", "gcp", "azure", "saas", "self"];

export interface LibraryItem {
  ref: string;
  title: string;
  subtitle: string;
  category: string;
  cloud?: Cloud;
  preset?: Preset;
  type: ComponentType;
  haystack: string;
  tooltip: string;
  selfHostable: boolean;
}

export function libraryItems(): LibraryItem[] {
  const generic: LibraryItem[] = listComponentTypes().map((t) => ({
    ref: t.type,
    title: t.title,
    subtitle: "Generic building block",
    category: BASE_CATEGORY[t.type],
    type: t,
    haystack: `${t.type} ${t.title} ${t.examples.join(" ")} generic`.toLowerCase(),
    tooltip: `${t.description}\n\nUse it for: ${t.examples.join(", ")}`,
    selfHostable: !!t.selfHost,
  }));
  const products: LibraryItem[] = listPresets().map((p) => {
    const t = getComponentType(p.type)!;
    const host = !!profileOf(p.id);
    return {
      ref: p.id,
      title: p.title,
      subtitle: `${p.vendor} · ${t.title}`,
      category: p.category,
      cloud: p.cloud,
      preset: p,
      type: t,
      haystack: `${p.id} ${p.title} ${p.vendor} ${p.keywords?.join(" ") ?? ""} ${t.title} ${t.type} ${host ? "self-hosted docker vps" : ""}`.toLowerCase(),
      tooltip: `${p.description}\n\nBehaves like: ${t.title}.${p.pricing ? `\nPricing: ${p.pricing}` : ""}${host && t.kind !== "source" && !t.model.host ? "\nCan run on your own servers: drop it into a server box." : ""}`,
      selfHostable: host,
    };
  });
  return [...products, ...generic];
}

function loadOpen(): Set<string> {
  try {
    const raw = localStorage.getItem("preflight-library-open");
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch {
    /* private mode */
  }
  return new Set(["sources", "streaming", "hosting", "networking"]);
}

export function Palette() {
  const [q, setQ] = useState("");
  const [cloud, setCloud] = useState<CloudFilter>("all");
  const [open, setOpen] = useState<Set<string>>(loadOpen);
  const items = useMemo(libraryItems, []);
  const needle = q.trim().toLowerCase();
  const filtered = items.filter((it) => {
    if (cloud !== "all" && it.cloud !== cloud) return false;
    if (!needle) return true;
    return needle.split(/\s+/).every((w) => it.haystack.includes(w));
  });
  const searching = needle.length > 0 || cloud !== "all";
  const products = items.filter((i) => i.preset).length;

  const toggle = (id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem("preflight-library-open", JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  return (
    <aside className="col-start-1 row-start-2 flex min-h-0 flex-col border-r border-border bg-surface" data-tour="library">
      <div className="grid gap-2.5 border-b border-border px-3 pt-3 pb-3">
        <div>
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] font-semibold">Library</span>
            <span className="font-mono text-[10.5px] text-subtle tabular">{products} products</span>
          </div>
          <p className="m-0 mt-0.5 text-[11.5px] leading-snug text-muted">Drag onto the canvas, or click to add.</p>
        </div>
        <label className="relative flex items-center">
          <Search size={14} className="pointer-events-none absolute left-2.5 text-subtle" />
          <input
            data-library-search
            className="h-8 w-full rounded-[6px] border border-border-strong/80 bg-input pr-8 pl-8 text-[12.5px] placeholder:text-subtle focus-ring focus:border-ring"
            placeholder="Search: Postgres, Kafka, Hetzner…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q ? (
            <Button variant="ghost" size="icon-sm" className="absolute right-0.5 size-7" onClick={() => setQ("")} aria-label="Clear search">
              <X size={13} />
            </Button>
          ) : (
            <Kbd className="pointer-events-none absolute right-2">/</Kbd>
          )}
        </label>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by where it runs">
          {FILTERS.map((f) => (
            <button
              key={f}
              className={cn(
                "h-6 rounded-[4px] border px-2 text-[11px] font-medium whitespace-nowrap transition-colors focus-ring",
                cloud === f ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted hover:bg-surface-2 hover:text-foreground",
              )}
              onClick={() => setCloud(cloud === f ? "all" : f)}
              aria-pressed={cloud === f}
              title={cloud === f ? "Show everything" : f === "self" ? "Open-source products you run on your own servers" : f === "saas" ? "Hosted services from independent vendors" : `Only ${CLOUD_LABELS[f]} products`}
            >
              {f === "gcp" ? "Google" : f === "self" ? "Self-hosted" : CLOUD_LABELS[f]}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
        {CATEGORIES.map((cat) => {
          const list = filtered.filter((i) => i.category === cat.id);
          if (!list.length) return null;
          const isOpen = searching || open.has(cat.id);
          return (
            <section key={cat.id} className="mb-0.5">
              <button
                className="flex w-full items-center gap-1.5 rounded-[5px] px-1.5 py-1.5 text-left text-[12px] font-medium text-foreground/85 hover:bg-surface-2 hover:text-foreground disabled:hover:bg-transparent"
                onClick={() => toggle(cat.id)}
                disabled={searching}
              >
                <ChevronRight size={13} className={cn("shrink-0 transition-transform", isOpen && "rotate-90")} />
                <span className="flex-1 truncate">{cat.label}</span>
                <span className="font-mono text-[10.5px] text-subtle tabular">{list.length}</span>
              </button>
              {isOpen && (
                <div className="mb-1 grid gap-px">
                  {list.map((it) => (
                    <Tip key={it.ref} content={it.tooltip} side="right">
                      <div
                        className="group flex cursor-grab items-center gap-2.5 rounded-[5px] px-1.5 py-1.5 hover:bg-surface-2 active:cursor-grabbing"
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("application/preflight-type", it.ref);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onClick={() => useStore.getState().addComponent(it.ref)}
                      >
                        <ProductTile preset={it.preset} type={it.type} size={24} />
                        <span className="grid min-w-0 flex-1">
                          <span className="truncate text-[12.5px] leading-tight font-medium">{it.title}</span>
                          <span className="truncate text-[11px] leading-tight text-subtle">{it.subtitle}</span>
                        </span>
                        {it.selfHostable && it.type.kind !== "source" && !it.type.model.host && it.cloud === "self" && (
                          <Badge className="hidden px-1 text-[10px] group-hover:inline-flex">server</Badge>
                        )}
                      </div>
                    </Tip>
                  ))}
                </div>
              )}
            </section>
          );
        })}
        {filtered.length === 0 && (
          <div className="px-4 py-8 text-center text-[12px] leading-relaxed text-muted">
            Nothing matches “{q}”.
            <br />
            Try a vendor (Hetzner), a product (Postgres) or what it does (queue, warehouse). Every category also has generic building blocks.
          </div>
        )}
      </div>
    </aside>
  );
}
