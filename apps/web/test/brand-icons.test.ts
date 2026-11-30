import { describe, expect, it } from "vitest";
import { getPreset, listPresets } from "@preflight/core";
import { BRAND_ICONS } from "../src/brandIcons";

describe("brand icons", () => {
  it("only reference catalog products and carry a usable SVG body", () => {
    for (const [id, icon] of Object.entries(BRAND_ICONS)) {
      expect(getPreset(id), `unknown preset ${id}: run npm run brand:icons`).toBeDefined();
      expect(icon.body).toMatch(/^<(path|g|defs|circle|rect|polygon|ellipse|linearGradient|radialGradient|mask|clipPath)\b/);
      expect(icon.viewBox).toMatch(/^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/);
      if (icon.hex !== undefined) expect(icon.hex).toMatch(/^[0-9A-Fa-f]{6}$/);
    }
  });

  it("cover a large share of the catalog", () => {
    expect(Object.keys(BRAND_ICONS).length / listPresets().length).toBeGreaterThan(0.7);
  });
});
