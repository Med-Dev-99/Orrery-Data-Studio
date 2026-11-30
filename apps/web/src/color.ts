/** Relative luminance (sRGB) of a #rrggbb colour. */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const v = parseInt(m[1], 16);
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** Text colour that reads on a product colour. */
export function readableOn(hex: string): string {
  return luminance(hex) > 0.42 ? "#111318" : "#ffffff";
}

/**
 * Fill for a single-colour brand logo on a light/dark-neutral tile: the brand colour, unless it is near-black or
 * near-white (GitHub, Vercel, Ollama…), in which case the theme's text colour keeps it visible in both themes.
 */
export function logoFill(hex: string): string {
  const l = luminance(hex.startsWith("#") ? hex : `#${hex}`);
  return l < 0.04 || l > 0.8 ? "var(--foreground)" : hex.startsWith("#") ? hex : `#${hex}`;
}

/** Full-colour logos carry their own colours (some with black parts): they sit on a light tile in both themes. */
export const COLOR_LOGO_TILE = { background: "#fbfaf7", borderColor: "rgb(27 26 23 / 0.1)" };

/** Single-colour mark or monogram on a tile tinted with the brand colour. Shared by the studio and the landing page. */
export function logoTileStyle(hex: string): { background: string; borderColor: string } {
  const c = hex.startsWith("#") ? hex : `#${hex}`;
  const neutral = luminance(c) < 0.04 || luminance(c) > 0.8;
  return neutral
    ? { background: "var(--surface-2)", borderColor: "var(--border-strong)" }
    : { background: `color-mix(in srgb, ${c} 11%, var(--surface))`, borderColor: `color-mix(in srgb, ${c} 32%, transparent)` };
}
