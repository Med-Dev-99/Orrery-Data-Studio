import { Braces, BrainCircuit, Building2, FolderInput, House, MousePointerClick, Package, Webhook, type LucideIcon } from "lucide-react";

/**
 * Glyphs for catalog products that are not brands (a custom app, partner webhooks, your own hardware). The generator
 * (scripts/brand-icons.ts, GLYPH) refers to them by these names; brand-icons.test.ts checks every name resolves.
 */
export const BRAND_GLYPHS: Record<string, LucideIcon> = {
  "mouse-pointer-click": MousePointerClick,
  "folder-input": FolderInput,
  webhook: Webhook,
  braces: Braces,
  "brain-circuit": BrainCircuit,
  package: Package,
  house: House,
  "building-2": Building2,
};
