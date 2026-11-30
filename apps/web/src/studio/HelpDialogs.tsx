import { useState } from "react";
import { Search, X } from "lucide-react";
import { useStore } from "../store";
import { GLOSSARY, GLOSSARY_GROUPS } from "../glossary";
import { Button, Dialog, Kbd } from "../components/ui";

function Header({ eyebrow, title, text, onClose }: { eyebrow: string; title: string; text: string; onClose: () => void }) {
  return (
    <div className="flex items-start gap-3 border-b border-border px-5 pt-4 pb-3">
      <div className="min-w-0 flex-1">
        <div className="eyebrow">{eyebrow}</div>
        <h2 className="mt-1 mb-0.5 text-[17px] font-semibold tracking-tight">{title}</h2>
        <p className="m-0 text-[12.5px] text-muted">{text}</p>
      </div>
      <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close">
        <X size={15} />
      </Button>
    </div>
  );
}

export function GlossaryDialog() {
  const open = useStore((s) => s.glossaryOpen);
  const [q, setQ] = useState("");
  const st = useStore.getState();
  const needle = q.trim().toLowerCase();
  const terms = Object.entries(GLOSSARY).filter(([, t]) => !needle || `${t.title} ${t.text}`.toLowerCase().includes(needle));
  return (
    <Dialog open={open} onOpenChange={(o) => st.setGlossaryOpen(o)} title="Glossary" className="top-[8vh] w-[720px]">
      <Header eyebrow="Help" title="Glossary" text="Every metric and label in the studio, defined." onClose={() => st.setGlossaryOpen(false)} />
      <div className="border-b border-border px-5 py-2.5">
        <label className="relative flex items-center">
          <Search size={14} className="pointer-events-none absolute left-2.5 text-subtle" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search: lag, p99, SLO…" className="h-8 w-full rounded-[6px] border border-border-strong/80 bg-input pr-2 pl-8 text-[12.5px] outline-none placeholder:text-subtle focus:border-ring" />
        </label>
      </div>
      <div className="max-h-[62vh] overflow-y-auto px-5 pt-1 pb-5">
        {GLOSSARY_GROUPS.map((g) => {
          const list = terms.filter(([, t]) => t.group === g);
          if (!list.length) return null;
          return (
            <section key={g}>
              <div className="eyebrow mt-4 mb-1.5">{g}</div>
              <dl className="m-0 grid gap-0 divide-y divide-border rounded-[8px] border border-border bg-surface">
                {list.map(([k, t]) => (
                  <div key={k} className="grid gap-1 px-3.5 py-2.5 sm:grid-cols-[170px_1fr] sm:gap-4">
                    <dt className="text-[12.5px] font-semibold">{t.title}</dt>
                    <dd className="m-0 text-[12.5px] leading-relaxed text-muted">{t.text}</dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
        {terms.length === 0 && <div className="py-10 text-center text-[12.5px] text-muted">No term matches “{q}”.</div>}
      </div>
    </Dialog>
  );
}

const SHORTCUTS: Array<[string, string[]]> = [
  ["Search everything (add, open, run)", ["Ctrl", "K"]],
  ["Add a component at the centre", ["A"]],
  ["Add a sticky note", ["N"]],
  ["Add a component at a spot", ["Double-click"]],
  ["Search the library", ["/"]],
  ["Run the simulation", ["Ctrl", "Enter"]],
  ["Replay / pause the simulation", ["Space"]],
  ["Delete the selection", ["Delete"]],
  ["Undo", ["Ctrl", "Z"]],
  ["Redo", ["Ctrl", "Shift", "Z"]],
  ["Show / hide the library", ["["]],
  ["Show / hide the details panel", ["]"]],
  ["Select several", ["Shift", "Drag"]],
  ["Pan the canvas", ["Drag empty space"]],
  ["Zoom", ["Scroll"]],
  ["This list", ["?"]],
];

export function ShortcutsDialog() {
  const open = useStore((s) => s.shortcutsOpen);
  const st = useStore.getState();
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  return (
    <Dialog open={open} onOpenChange={(o) => st.setShortcutsOpen(o)} title="Keyboard shortcuts" className="w-[520px]">
      <Header eyebrow="Help" title="Keyboard shortcuts" text={mac ? "Ctrl means ⌘ on a Mac." : "Work faster on the canvas."} onClose={() => st.setShortcutsOpen(false)} />
      <div className="divide-y divide-border px-5 py-2">
        {SHORTCUTS.map(([label, keys]) => (
          <div key={label} className="flex items-center justify-between gap-4 py-2 text-[12.5px]">
            <span>{label}</span>
            <span className="flex shrink-0 gap-1">
              {keys.map((k) => (
                <Kbd key={k} className="h-5 px-1.5 text-[10.5px]">
                  {mac && k === "Ctrl" ? "⌘" : k}
                </Kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
