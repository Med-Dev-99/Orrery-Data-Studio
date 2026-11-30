#!/usr/bin/env node
// Runs the TypeScript CLI directly through tsx (no build step).
import { register } from "tsx/esm/api";
register();
const { main } = await import("../src/main.ts");
const cmd = process.argv[2] ?? "";
const code = await main(process.argv.slice(2));
if (!["serve", "mcp"].includes(cmd)) process.exit(code);
