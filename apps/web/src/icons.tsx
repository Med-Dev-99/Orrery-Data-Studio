import {
  AppWindow,
  Archive,
  BadgeCheck,
  BellRing,
  Blocks,
  BrainCircuit,
  ChartColumn,
  ChartScatter,
  Cloud,
  Container,
  Cpu,
  Database,
  DatabaseZap,
  Download,
  FileCode,
  FileInput,
  Flame,
  Funnel,
  GitBranch,
  Globe,
  Inbox,
  KeyRound,
  Layers,
  LayoutDashboard,
  Library,
  MemoryStick,
  RadioTower,
  Route,
  Search,
  Send,
  Sheet,
  ShieldCheck,
  Smartphone,
  Sparkles,
  SquareFunction,
  SquareTerminal,
  Table,
  Warehouse,
  WavesHorizontal,
  Workflow,
  Zap,
  Box,
  Server,
  LayoutGrid,
  Split,
  Wrench,
  ArchiveRestore,
  type LucideIcon,
} from "lucide-react";
import { getComponentType, getPreset, type ComponentType, type Preset } from "@preflight/core";
import { FAMILY_COLORS } from "./ui";
import { COLOR_LOGO_TILE, logoFill, logoTileStyle, readableOn } from "./color";
import { BRAND_ICONS } from "./brandIcons";
import { BRAND_GLYPHS } from "./brandGlyphs";

/** Vendor avatar images live in public/brand/ and are served next to the app, wherever it is mounted. */
export const brandImageUrl = (image: string) => `${import.meta.env.BASE_URL}${image}`;

/** Icon names used by the catalog (`ComponentType.icon`) mapped to icon components. */
const ICONS: Record<string, LucideIcon> = {
  smartphone: Smartphone,
  cpu: Cpu,
  "database-zap": DatabaseZap,
  cloud: Cloud,
  "file-input": FileInput,
  "git-branch": GitBranch,
  download: Download,
  funnel: Funnel,
  globe: Globe,
  route: Route,
  layers: Layers,
  waves: WavesHorizontal,
  "radio-tower": RadioTower,
  inbox: Inbox,
  zap: Zap,
  sparkles: Sparkles,
  container: Container,
  "square-function": SquareFunction,
  "brain-circuit": BrainCircuit,
  flame: Flame,
  blocks: Blocks,
  "file-code": FileCode,
  archive: Archive,
  table: Table,
  sheet: Sheet,
  database: Database,
  "memory-stick": MemoryStick,
  "chart-column": ChartColumn,
  "key-round": KeyRound,
  search: Search,
  "chart-scatter": ChartScatter,
  warehouse: Warehouse,
  "square-terminal": SquareTerminal,
  workflow: Workflow,
  "layout-dashboard": LayoutDashboard,
  send: Send,
  "bell-ring": BellRing,
  "app-window": AppWindow,
  "shield-check": ShieldCheck,
  "badge-check": BadgeCheck,
  library: Library,
  server: Server,
  "layout-grid": LayoutGrid,
  split: Split,
  wrench: Wrench,
  "archive-restore": ArchiveRestore,
};

export function TypeIcon({ name, size = 15, strokeWidth = 1.8 }: { name: string; size?: number; strokeWidth?: number }) {
  const I = ICONS[name] ?? Box;
  return <I size={size} strokeWidth={strokeWidth} aria-hidden />;
}

export { readableOn };

/**
 * Product tile: the product's real logo (brandIcons.ts: an SVG mark, or the vendor's avatar image), a glyph for
 * products that are not brands, otherwise a monogram on the product colour; generic types show their behaviour icon.
 */
export function ProductTile({ preset, type, size = 28 }: { preset?: Preset; type?: ComponentType; size?: number }) {
  const logo = preset ? BRAND_ICONS[preset.id] : undefined;
  const radius = Math.max(5, Math.round(size * 0.24));
  if (logo && "body" in logo) {
    return (
      <span className="inline-flex shrink-0 items-center justify-center border" style={{ width: size, height: size, borderRadius: radius, ...(logo.hex ? logoTileStyle(logo.hex) : COLOR_LOGO_TILE) }} aria-hidden>
        <LogoSvg logo={logo} size={Math.round(size * (logo.hex ? 0.58 : 0.64))} />
      </span>
    );
  }
  if (logo && "image" in logo) {
    // Avatars are square brand images with their own background: they are the tile.
    return (
      <span className="inline-flex shrink-0 overflow-hidden border" style={{ width: size, height: size, borderRadius: radius, borderColor: COLOR_LOGO_TILE.borderColor }} aria-hidden>
        <img src={brandImageUrl(logo.image)} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} className="size-full object-cover" />
      </span>
    );
  }
  const Glyph = logo && "glyph" in logo ? BRAND_GLYPHS[logo.glyph] : undefined;
  if (Glyph && preset) {
    return (
      <span className="inline-flex shrink-0 items-center justify-center border" style={{ width: size, height: size, borderRadius: radius, ...logoTileStyle(preset.color), color: logoFill(preset.color) }} aria-hidden>
        <Glyph size={Math.round(size * 0.55)} strokeWidth={1.8} />
      </span>
    );
  }
  if (preset) {
    const mark = preset.mark;
    const fs = Math.round(size * (mark.length >= 4 ? 0.3 : mark.length === 3 ? 0.34 : mark.length === 2 ? 0.4 : 0.52));
    return (
      <span className="inline-flex shrink-0 select-none items-center justify-center border font-bold tracking-tight leading-none" style={{ width: size, height: size, ...logoTileStyle(preset.color), color: logoFill(preset.color), fontSize: fs, borderRadius: Math.max(5, Math.round(size * 0.24)) }} aria-hidden>
        {mark}
      </span>
    );
  }
  const fam = type ? FAMILY_COLORS[type.family] : "#64748b";
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-md border" style={{ width: size, height: size, color: fam, background: `color-mix(in srgb, ${fam} 12%, transparent)`, borderColor: `color-mix(in srgb, ${fam} 30%, transparent)`, borderRadius: Math.max(5, Math.round(size * 0.24)) }} aria-hidden>
      <TypeIcon name={type?.icon ?? "box"} size={Math.round(size * 0.55)} />
    </span>
  );
}

/** A brand logo as inline SVG: single-colour marks are filled with the brand colour, full-colour logos as drawn. */
export function LogoSvg({ logo, size, className }: { logo: { viewBox: string; body: string; hex?: string }; size?: number; className?: string }) {
  return <svg viewBox={logo.viewBox} width={size} height={size} className={className} fill={logo.hex ? logoFill(logo.hex) : undefined} dangerouslySetInnerHTML={{ __html: logo.body }} />;
}

/** Tile for a spec type reference (preset id or base type id). */
export function RefTile({ typeRef, size }: { typeRef: string; size?: number }) {
  const preset = getPreset(typeRef);
  const type = getComponentType(preset ? preset.type : typeRef);
  return <ProductTile preset={preset} type={type} size={size} />;
}
