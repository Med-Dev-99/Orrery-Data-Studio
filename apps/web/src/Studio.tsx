import { useEffect } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Toaster, toast } from "sonner";
import { useStore } from "./store";
import { useTheme } from "./theme";
import { TopBar } from "./TopBar";
import { Palette } from "./Palette";
import { Canvas } from "./canvas/Canvas";
import { Inspector } from "./Inspector";
import { Dock } from "./Dock";
import { CommandPalette } from "./CommandPalette";
import { StartScreen } from "./studio/StartScreen";
import { ImportDialog } from "./studio/ImportDialog";
import { GlossaryDialog, ShortcutsDialog } from "./studio/HelpDialogs";
import { Tour } from "./studio/Tour";
import { TooltipProvider } from "./components/ui";
import { getFlag } from "./designs";

export default function Studio() {
  const theme = useTheme();
  const error = useStore((s) => s.error);
  const booted = useStore((s) => s.booted);
  const startOpen = useStore((s) => s.startOpen);
  const tourStep = useStore((s) => s.tourStep);
  const libraryOpen = useStore((s) => s.libraryOpen);
  const inspectorOpen = useStore((s) => s.inspectorOpen);

  useEffect(() => {
    useStore.getState().boot();
    document.title = "Studio · Preflight";
    return () => {
      document.title = "Preflight · Load-test your data architecture before it exists";
    };
  }, []);

  // First visit: once a design is on screen (start screen closed), offer the guided tour.
  useEffect(() => {
    if (!booted || startOpen || tourStep !== null || getFlag("tour-done")) return;
    const t = setTimeout(() => useStore.getState().setTourStep(0), 500);
    return () => clearTimeout(t);
  }, [booted, startOpen, tourStep]);

  // Replay loop: advances the playhead at the chosen speed (samples per second), stops at the end for the verdict.
  const playing = useStore((s) => s.playing);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const step = (now: number) => {
      const st = useStore.getState();
      const sim = st.sim;
      if (!sim || !st.playing) return;
      acc += ((now - last) / 1000) * st.playSpeed;
      last = now;
      const inc = Math.floor(acc);
      if (inc >= 1) {
        acc -= inc;
        const n = sim.series.t.length;
        const p = (st.playback ?? 0) + inc;
        if (p >= n - 1) {
          useStore.setState({ playback: n - 1, playing: false });
          return;
        }
        st.setPlayback(p);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {
    if (!error) return;
    toast.error("Something went wrong", { description: error });
    useStore.setState({ error: undefined });
  }, [error]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        st.setPaletteOpen(!st.paletteOpen);
        return;
      }
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return;
      if (st.startOpen || st.tourStep !== null || st.paletteOpen || st.quickAdd) return;
      if (e.key === "/") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>("[data-library-search]")?.focus();
      } else if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        st.undo();
      } else if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault();
        st.redo();
      } else if (e.key === " " && st.sim) {
        e.preventDefault();
        const end = st.sim.series.t.length - 1;
        if (!st.playing && (st.playback ?? end) >= end) useStore.setState({ playback: 0, playing: true });
        else st.setPlaying(!st.playing);
      } else if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        st.setShortcutsOpen(true);
      } else if (!mod && !e.altKey && (e.key === "n" || e.key === "N")) {
        e.preventDefault();
        window.dispatchEvent(new Event("preflight:add-note"));
      } else if (!mod && !e.altKey && (e.key === "a" || e.key === "A")) {
        e.preventDefault();
        window.dispatchEvent(new Event("preflight:quick-add"));
      } else if (e.key === "[" && !mod) {
        e.preventDefault();
        st.setPanels({ library: !st.libraryOpen });
      } else if (e.key === "]" && !mod) {
        e.preventDefault();
        st.setPanels({ inspector: !st.inspectorOpen });
      } else if (e.key === "Enter" && mod && st.arch) {
        e.preventDefault();
        void st.runSimulation();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <TooltipProvider delayDuration={250}>
      <ReactFlowProvider>
        <div className="grid h-screen grid-rows-[52px_minmax(0,1fr)_auto] overflow-hidden bg-background" style={{ gridTemplateColumns: `${libraryOpen ? "264px" : "0px"} minmax(0,1fr) ${inspectorOpen ? "336px" : "0px"}` }}>
          <TopBar />
          {libraryOpen && <Palette />}
          <Canvas />
          {inspectorOpen && <Inspector />}
          <Dock />
        </div>
        <CommandPalette />
        <StartScreen />
        <ImportDialog />
        <GlossaryDialog />
        <ShortcutsDialog />
        <Tour />
        <Toaster theme={theme} position="bottom-right" offset={60} toastOptions={{ classNames: { toast: "!bg-surface !border-border !text-foreground !shadow-pop !rounded-[8px] !font-sans", description: "!text-muted" } }} />
      </ReactFlowProvider>
    </TooltipProvider>
  );
}
