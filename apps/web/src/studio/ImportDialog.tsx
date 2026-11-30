import { X } from "lucide-react";
import { useStore } from "../store";
import { ImportPanel } from "../panels/IOPanels";
import { Button, Dialog } from "../components/ui";

export function ImportDialog() {
  const open = useStore((s) => s.importOpen);
  const st = useStore.getState();
  const close = () => {
    st.setImportOpen(false);
    if (!useStore.getState().designId) st.setStartOpen(true);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? st.setImportOpen(true) : close())} title="Import" className="w-[820px]">
      <div className="flex items-start gap-3 border-b border-border px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <div className="eyebrow">Import</div>
          <h2 className="mt-1 mb-0.5 text-[17px] font-semibold tracking-tight">Bring the stack you run today</h2>
          <p className="m-0 text-[12.5px] text-muted">Preflight builds a design from your files, as a new design. Nothing is uploaded.</p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={close} aria-label="Close">
          <X size={15} />
        </Button>
      </div>
      <div className="p-5">
        <ImportPanel onLoaded={() => st.setImportOpen(false)} />
      </div>
    </Dialog>
  );
}
