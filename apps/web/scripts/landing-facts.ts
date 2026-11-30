/** Regenerates apps/web/src/landing/facts.json from the catalog and engine: `npm run landing:facts`. */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeFacts } from "../src/landing/computeFacts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

export function readExamples(): Record<string, string> {
  const dir = join(root, "examples");
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith(".yaml"))
      .map((f) => [f.replace(/\.yaml$/, ""), readFileSync(join(dir, f), "utf8")]),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = join(here, "../src/landing/facts.json");
  writeFileSync(out, JSON.stringify(computeFacts(readExamples()), null, 2) + "\n");
  console.log(`wrote ${out}`);
}
