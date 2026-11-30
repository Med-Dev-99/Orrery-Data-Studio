import { memo, useMemo } from "react";
import type { ArchitectureSpec } from "@preflight/core";
import { previewShape } from "./previewShape";
import { ShapeSvg } from "./ShapeSvg";

/** Static thumbnail of a design: boxes, server frames and flows, drawn from the saved layout. */
function MiniPreviewImpl({ spec, className, accentFlows }: { spec: ArchitectureSpec; className?: string; accentFlows?: boolean }) {
  const shape = useMemo(() => previewShape(spec), [spec]);
  return <ShapeSvg shape={shape} className={className} accentFlows={accentFlows} />;
}

export const MiniPreview = memo(MiniPreviewImpl);
