import { describe, expect, it } from "vitest";
import { analyze, parseArchitectureYaml, resolveArchitecture, stringifyArchitecture, type ArchitectureSpec } from "../src";

const base: ArchitectureSpec = {
  name: "notes-demo",
  components: { app: { type: "source.events" }, api: { type: "ingest.gateway" } },
  flows: ["app -> api"],
};

describe("canvas notes", () => {
  it("round-trips notes through YAML and keeps them out of the model", () => {
    const spec: ArchitectureSpec = { ...base, notes: { n1: { text: "Ask finance about the 06:00 deadline", x: 40, y: -120, width: 220, color: "yellow" } } };
    const yaml = stringifyArchitecture(spec);
    expect(yaml.indexOf("notes:")).toBeGreaterThan(yaml.indexOf("flows:"));
    const back = parseArchitectureYaml(yaml);
    expect(back.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(back.spec?.notes).toEqual(spec.notes);
    // Notes are visual only: the analysis is identical with and without them.
    const withNotes = analyze(back.arch!, { scenario: "baseline", load: "peak" });
    const without = analyze(resolveArchitecture(base).arch!, { scenario: "baseline", load: "peak" });
    expect(withNotes.monthlyCost).toBeCloseTo(without.monthlyCost, 9);
    expect(withNotes.maxRho).toBeCloseTo(without.maxRho, 9);
  });

  it("rejects malformed notes", () => {
    const r = resolveArchitecture({ ...base, notes: { n1: { text: "x", x: 0, y: 0, color: "purple" } } } as unknown as ArchitectureSpec);
    expect(r.arch).toBeUndefined();
    expect(r.issues.some((i) => i.path.startsWith("notes"))).toBe(true);
  });
});
