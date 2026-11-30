import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computeFacts } from "../src/landing/computeFacts";
import { readExamples } from "../scripts/landing-facts";

const here = dirname(fileURLToPath(import.meta.url));

describe("landing page facts", () => {
  it("match the catalog and engine (run `npm run landing:facts` after changing either)", () => {
    const committed = JSON.parse(readFileSync(join(here, "../src/landing/facts.json"), "utf8"));
    expect(committed).toEqual(JSON.parse(JSON.stringify(computeFacts(readExamples()))));
  });

  it("tell the Black Friday story the page describes", () => {
    const f = computeFacts(readExamples());
    expect(f.fraud.normal.goalsPassed).toBe(f.fraud.normal.goalsTotal);
    expect(f.fraud.peak.busiestRho).toBeGreaterThan(1);
    expect(f.fraud.peak.goals.find((g) => g.name === "fraud_decision")?.pass).toBe(false);
    expect(f.ci.blocked).toBe(true);
  });
});
