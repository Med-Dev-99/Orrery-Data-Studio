import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPreset, listPresets } from "@preflight/core";
import { BRAND_ICONS } from "../src/brandIcons";
import { BRAND_GLYPHS } from "../src/brandGlyphs";

const PUBLIC = join(import.meta.dirname, "../public");
const PNG = [0x89, 0x50, 0x4e, 0x47];

describe("brand icons", () => {
  it("only reference catalog products and carry something drawable", () => {
    for (const [id, icon] of Object.entries(BRAND_ICONS)) {
      expect(getPreset(id), `unknown preset ${id}: run npm run brand:icons`).toBeDefined();
      if ("body" in icon) {
        expect(icon.body).toMatch(/^<(path|g|defs|circle|rect|polygon|ellipse|linearGradient|radialGradient|mask|clipPath)\b/);
        expect(icon.viewBox).toMatch(/^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/);
        if (icon.hex !== undefined) expect(icon.hex).toMatch(/^[0-9A-Fa-f]{6}$/);
      } else if ("image" in icon) {
        const file = join(PUBLIC, icon.image);
        expect(existsSync(file), `${id}: ${icon.image} missing, run npm run brand:icons -- --fetch`).toBe(true);
        expect([...readFileSync(file).subarray(0, 4)], `${id}: ${icon.image} is not a PNG`).toEqual(PNG);
      } else {
        expect(BRAND_GLYPHS[icon.glyph], `${id}: glyph ${icon.glyph} is not in brandGlyphs.ts`).toBeDefined();
      }
    }
  });

  it("give almost every catalog product an icon", () => {
    expect(Object.keys(BRAND_ICONS).length / listPresets().length).toBeGreaterThan(0.98);
  });
});
