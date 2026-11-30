import { useMemo, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowRight, FolderOpen, PencilRuler, Sparkles, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { EXAMPLES, exampleSpec, useStore } from "../store";
import { listDesigns, timeAgo, type SavedDesign } from "../designs";
import { Badge, Button, cn } from "../components/ui";
import { Logo } from "../components/Logo";
import { MiniPreview } from "./MiniPreview";

function Choice({ icon: Icon, title, text, onClick, primary, note }: { icon: typeof Upload; title: string; text: string; onClick: () => void; primary?: boolean; note?: string }) {
  return (
    <button
      onClick={onClick}
      data-autofocus={primary ? "" : undefined}
      className={cn(
        "group flex min-h-36 flex-col items-start rounded-[10px] border p-4 text-left transition-[border-color,background-color,transform] hover:-translate-y-px focus-ring",
        primary ? "border-foreground bg-foreground text-background" : "border-border bg-surface hover:border-border-strong",
      )}
    >
      <span className={cn("flex size-9 items-center justify-center rounded-[8px]", primary ? "bg-background/12" : "bg-surface-2")}>
        <Icon size={18} strokeWidth={1.8} className={primary ? "text-background" : "text-foreground"} />
      </span>
      <span className="mt-auto flex w-full items-center gap-1.5 pt-6 text-[14px] font-semibold">
        {title}
        <ArrowRight size={14} className="ml-auto opacity-0 transition-opacity group-hover:opacity-100" />
      </span>
      <span className={cn("mt-1 text-[12px] leading-snug", primary ? "text-background/70" : "text-muted")}>{text}</span>
      {note && <span className={cn("mt-2 font-mono text-[10px] tracking-wide uppercase", primary ? "text-background/50" : "text-subtle")}>{note}</span>}
    </button>
  );
}

function DesignRow({ d, current, onOpen, onDelete }: { d: SavedDesign; current: boolean; onOpen: () => void; onDelete: () => void }) {
  const n = Object.keys(d.spec.components ?? {}).length;
  return (
    <div className="group flex items-center gap-3 rounded-[8px] border border-border bg-surface p-2 pr-3 transition-colors hover:border-border-strong">
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left focus-ring">
        <span className="blueprint flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-border bg-background">
          <MiniPreview spec={d.spec} className="h-full w-full p-1" />
        </span>
        <span className="grid min-w-0">
          <span className="flex items-center gap-2 truncate text-[13px] font-medium">
            {d.name}
            {current && <Badge tone="primary">Open now</Badge>}
          </span>
          <span className="truncate text-[11.5px] text-muted">
            {n === 0 ? "Empty canvas" : `${n} component${n === 1 ? "" : "s"}`} · edited {timeAgo(d.updatedAt)}
          </span>
        </span>
      </button>
      <Button variant="ghost" size="icon-sm" className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={onDelete} aria-label={`Delete ${d.name}`}>
        <Trash2 size={14} />
      </Button>
    </div>
  );
}

/** "New design" home: blank canvas, templates, import, AI architect, and the designs saved in this browser. */
export function StartScreen() {
  const open = useStore((s) => s.startOpen);
  const designId = useStore((s) => s.designId);
  const [version, setVersion] = useState(0);
  const st = useStore.getState();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const designs = useMemo(() => (open ? listDesigns() : []), [open, version]);
  const templates = useMemo(() => (open ? EXAMPLES.map((e) => ({ ...e, spec: exampleSpec(e.id)! })).filter((t) => t.spec) : []), [open]);

  const close = () => {
    st.setStartOpen(false);
    // Never leave the user on an unsaved canvas.
    if (!useStore.getState().designId) st.newDesign();
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => (o ? st.setStartOpen(true) : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[#0c0b09]/50" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
          }}
          className="animate-fade-up fixed inset-3 z-50 mx-auto flex max-w-[1120px] flex-col overflow-hidden rounded-[12px] border border-border bg-background shadow-pop sm:inset-6">
          <DialogPrimitive.Title className="sr-only">Start a design</DialogPrimitive.Title>
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-5">
            <Logo size={22} />
            <span className="text-[14px] font-semibold tracking-tight">Preflight</span>
            <span className="ml-3 text-[12px] text-muted">Studio</span>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size="icon" className="ml-auto" aria-label="Close">
                <X size={16} />
              </Button>
            </DialogPrimitive.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[1040px] px-6 pt-8 pb-12">
              <div className="eyebrow">New design</div>
              <h1 className="mt-2 mb-2 text-[28px] leading-tight font-semibold tracking-tight">What are you building?</h1>
              <p className="m-0 max-w-xl text-[14px] leading-relaxed text-muted">Sketch it on a blank canvas, start from a design that already works, or bring the stack you run today. Everything stays in this browser.</p>

              <div className="mt-6 grid gap-3 md:grid-cols-3">
                <Choice
                  primary
                  icon={PencilRuler}
                  title="Blank canvas"
                  text="An empty whiteboard. Add components, connect them, drop sticky notes, and check it as you go."
                  onClick={() => {
                    st.newDesign();
                    toast("New blank design", { description: "Double-click the canvas or use + Component to add the first piece." });
                  }}
                />
                <Choice
                  icon={Upload}
                  title="Import your stack"
                  text="Build the design from a dbt manifest, Terraform state, OpenLineage events or a Preflight YAML file."
                  note="Files never leave your machine"
                  onClick={() => {
                    st.setStartOpen(false);
                    st.setImportOpen(true);
                  }}
                />
                <Choice
                  icon={Sparkles}
                  title="Describe it to the AI"
                  text="Write your requirements in plain words. Claude drafts candidate designs and proves each one in the simulator."
                  note="Needs the local server + API key"
                  onClick={() => {
                    st.newDesign({ name: "AI draft" });
                    st.setTab("architect");
                  }}
                />
              </div>

              <div className="mt-10 flex items-baseline justify-between">
                <h2 className="m-0 text-[15px] font-semibold">Start from a template</h2>
                <span className="text-[12px] text-muted">Real architectures with traffic, goals and incidents already set up</span>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {templates.map((t) => (
                  <button
                    key={t.id}
                    className="group flex flex-col overflow-hidden rounded-[10px] border border-border bg-surface text-left transition-[border-color,transform] hover:-translate-y-px hover:border-border-strong focus-ring"
                    onClick={() => {
                      st.newDesign({ spec: t.spec });
                      toast(`Opened ${t.title}`, { description: "This is your own copy: change anything." });
                    }}
                  >
                    <span className="blueprint relative block h-36 border-b border-border bg-background">
                      <MiniPreview spec={t.spec} className="h-full w-full p-3" />
                      <span className="absolute top-2.5 left-2.5 rounded-[4px] border border-border bg-surface px-1.5 py-px font-mono text-[10px] tracking-wide text-muted uppercase">{t.tag}</span>
                    </span>
                    <span className="grid gap-1 p-3.5">
                      <span className="text-[13.5px] font-semibold">{t.title}</span>
                      <span className="line-clamp-2 text-[12px] leading-snug text-muted">{t.description}</span>
                      <span className="mt-1 font-mono text-[10.5px] text-subtle">
                        {Object.keys(t.spec.components).length} components · {new Set(["baseline", ...Object.keys(t.spec.scenarios ?? {})].filter((k) => k !== "growth")).size} traffic scenarios
                      </span>
                    </span>
                  </button>
                ))}
              </div>

              {designs.length > 0 && (
                <>
                  <div className="mt-10 flex items-baseline justify-between">
                    <h2 className="m-0 text-[15px] font-semibold">Your designs</h2>
                    <span className="flex items-center gap-1.5 text-[12px] text-muted">
                      <FolderOpen size={13} /> Saved automatically in this browser
                    </span>
                  </div>
                  <div className="mt-3 grid gap-2 md:grid-cols-2">
                    {designs.map((d) => (
                      <DesignRow
                        key={d.id}
                        d={d}
                        current={d.id === designId}
                        onOpen={() => (d.id === designId ? st.setStartOpen(false) : st.openDesign(d.id))}
                        onDelete={() => {
                          if (!confirm(`Delete “${d.name}” from this browser? This cannot be undone.`)) return;
                          st.deleteDesign(d.id);
                          st.setStartOpen(true);
                          setVersion((v) => v + 1);
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
