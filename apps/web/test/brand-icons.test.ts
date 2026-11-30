import { describe, expect, it } from "vitest";
import { getPreset, listPresets } from "@preflight/core";
import { BRAND_ICONS } from "../src/brandIcons";

describe("brand icons", () => {
  it("only reference catalog products and carry a usable SVG path and colour", () => {
    for (const [id, icon] of Object.entries(BRAND_ICONS)) {
      expect(getPreset(id), `unknown preset ${id}: run npm run brand:icons`).toBeDefined();
      expect(icon.path.length).toBeGreaterThan(10);
      expect(icon.hex).toMatch(/^[0-9A-Fa-f]{6}$/);
    }
  });

  it("cover a large share of the catalog", () => {
    expect(Object.keys(BRAND_ICONS).length / listPresets().length).toBeGreaterThan(0.45);
  });
});
