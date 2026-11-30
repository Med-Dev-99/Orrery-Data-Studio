import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { architectureJsonSchema, catalogSummary, diffArchitectures, parseArchitectureYaml, presetSummary, stringifyArchitecture } from "@preflight/core";
import { importDbt, importOpenLineage, importTerraformState, parseOpenLineage } from "@preflight/importers";
import { createToolContext, runTool, SPEC_FORMAT, toolDescriptions, toolSchemas, type ToolName } from "@preflight/agent";

export interface PreflightMcpOptions {
  /** Directory file paths are resolved against; reads outside it are refused. */
  root?: string;
  /** Directory with example specs exposed as resources. */
  examplesDir?: string;
  runs?: number;
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

/** Builds the Preflight MCP server: simulate, review, optimize, diff and generate from any MCP client. */
export function createPreflightMcpServer(opts: PreflightMcpOptions = {}): McpServer {
  const root = realpathSync(resolve(opts.root ?? process.cwd()));
  const ctx = createToolContext(opts.runs ?? 12);
  const server = new McpServer({ name: "preflight", version: "0.1.0" }, { instructions: `Preflight simulates data architectures before they are built. Write a spec, then validate → analyze → review → optimize → simulate. Every number you report must come from these tools.\n\n${SPEC_FORMAT}` });

  const readInside = (p: string): string => {
    const full = resolve(root, p);
    const rel = relative(root, full);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`Refusing to read outside ${root}: ${p}`);
    const real = realpathSync(full);
    const relReal = relative(root, real);
    if (relReal.startsWith("..") || isAbsolute(relReal)) throw new Error(`Refusing to follow a link outside ${root}: ${p}`);
    return readFileSync(real, "utf8");
  };
  /** Tools take either inline YAML or a path to a spec file. */
  const specFrom = (a: { spec_yaml?: string; spec_path?: string }): string => {
    if (a.spec_yaml) return a.spec_yaml;
    if (a.spec_path) return readInside(a.spec_path);
    throw new Error("Provide spec_yaml or spec_path");
  };

  for (const name of Object.keys(toolSchemas) as ToolName[]) {
    const schema = toolSchemas[name] as unknown as z.ZodObject<Record<string, z.ZodType>>;
    const shape: Record<string, z.ZodType> = { ...(schema.shape as Record<string, z.ZodType>) };
    if ("spec_yaml" in shape) {
      shape.spec_yaml = z.string().optional().describe("Spec YAML (or use spec_path)");
      shape.spec_path = z.string().optional().describe("Path to a spec file, relative to the server's working directory");
    }
    server.registerTool(
      name,
      { title: name.replace(/_/g, " "), description: toolDescriptions[name], inputSchema: shape, annotations: { readOnlyHint: true, openWorldHint: false } },
      async (args: Record<string, unknown>) => {
        try {
          const input = "spec_yaml" in shape ? { ...args, spec_yaml: specFrom(args as { spec_yaml?: string; spec_path?: string }) } : args;
          delete (input as Record<string, unknown>).spec_path;
          const out = await runTool(ctx, name, input);
          return text(out, out.startsWith("ERROR"));
        } catch (e) {
          return text(`ERROR: ${e instanceof Error ? e.message : String(e)}`, true);
        }
      },
    );
  }

  server.registerTool(
    "diff_architectures",
    {
      title: "diff architectures",
      description: "Architecture CI: compare a base and a head version of a spec across scenarios (cost, utilisation, SLOs, new findings). Returns the Markdown report a PR bot would post.",
      inputSchema: {
        base_yaml: z.string().optional(),
        base_path: z.string().optional(),
        head_yaml: z.string().optional(),
        head_path: z.string().optional(),
        runs: z.number().int().min(0).max(100).optional().describe("Monte Carlo runs per scenario (0 = analytic)"),
      },
      annotations: { readOnlyHint: true },
    },
    async (a: { base_yaml?: string; base_path?: string; head_yaml?: string; head_path?: string; runs?: number }) => {
      try {
        const base = parseArchitectureYaml(a.base_yaml ?? readInside(a.base_path ?? ""));
        const head = parseArchitectureYaml(a.head_yaml ?? readInside(a.head_path ?? ""));
        if (!base.arch || !head.arch) return text(`ERROR: ${[...base.issues, ...head.issues].filter((i) => i.severity === "error").map((i) => i.message).join("; ")}`, true);
        return text(diffArchitectures(base.arch, head.arch, { runs: a.runs ?? 0 }).markdown);
      } catch (e) {
        return text(`ERROR: ${e instanceof Error ? e.message : String(e)}`, true);
      }
    },
  );

  server.registerTool(
    "import_existing_platform",
    {
      title: "import existing platform",
      description: "Build a simulatable spec from an existing platform: dbt manifest.json (+ run_results.json), a Terraform state file, or OpenLineage events (JSON lines). Returns the spec YAML and what needs human input.",
      inputSchema: {
        format: z.enum(["dbt", "terraform", "openlineage"]),
        path: z.string().describe("manifest.json, terraform.tfstate or events.jsonl, relative to the working directory"),
        run_results_path: z.string().optional().describe("dbt only: run_results.json for measured durations"),
        warehouse_size: z.string().optional().describe("dbt only: size the durations were measured on (default M)"),
      },
      annotations: { readOnlyHint: true },
    },
    async (a: { format: "dbt" | "terraform" | "openlineage"; path: string; run_results_path?: string; warehouse_size?: string }) => {
      try {
        const raw = readInside(a.path);
        const r =
          a.format === "dbt"
            ? importDbt(JSON.parse(raw), a.run_results_path ? JSON.parse(readInside(a.run_results_path)) : undefined, { warehouseSize: a.warehouse_size })
            : a.format === "terraform"
              ? importTerraformState(JSON.parse(raw))
              : importOpenLineage(parseOpenLineage(raw));
        return text(
          [`${r.summary}`, r.warnings.length ? `Warnings:\n${r.warnings.map((w) => `- ${w}`).join("\n")}` : "", r.unmapped.length ? `Unmapped: ${r.unmapped.slice(0, 20).join(", ")}` : "", "```yaml", stringifyArchitecture(r.spec), "```"].filter(Boolean).join("\n"),
        );
      } catch (e) {
        return text(`ERROR: ${e instanceof Error ? e.message : String(e)}`, true);
      }
    },
  );

  server.registerResource("catalog", "preflight://catalog", { title: "Component catalog", description: "Every component type with parameters and defaults", mimeType: "application/json" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(catalogSummary(), null, 2) }],
  }));
  server.registerResource("products", "preflight://products", { title: "Product catalog", description: "Named products (Amazon MSK, Confluent Cloud, DynamoDB, Pinecone...) usable as component types, with the behaviour model each maps to", mimeType: "application/json" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(presetSummary(), null, 2) }],
  }));
  server.registerResource("spec-schema", "preflight://schema", { title: "Spec JSON Schema", description: "JSON Schema of the architecture spec", mimeType: "application/json" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(architectureJsonSchema(), null, 2) }],
  }));
  const examplesDir = opts.examplesDir;
  if (examplesDir) {
    let files: string[] = [];
    try {
      files = readdirSync(examplesDir).filter((f) => f.endsWith(".yaml"));
    } catch {
      files = [];
    }
    for (const f of files) {
      server.registerResource(`example-${f.replace(/\.yaml$/, "")}`, `preflight://examples/${f}`, { title: `Example: ${f}`, mimeType: "application/yaml" }, async (uri) => ({
        contents: [{ uri: uri.href, mimeType: "application/yaml", text: readFileSync(join(examplesDir, f), "utf8") }],
      }));
    }
  }

  server.registerPrompt(
    "design_architecture",
    { title: "Design a data architecture", description: "Design and verify 2-3 candidate architectures for requirements", argsSchema: { requirements: z.string() } },
    ({ requirements }: { requirements: string }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Design a data architecture for these requirements using the Preflight tools. Draft 2-3 different candidates as Preflight specs with SLOs and stress/failure scenarios; validate, analyze, review, optimize and simulate each; then compare them with the simulated numbers and recommend one with an ADR.\n\nRequirements:\n${requirements}`,
          },
        },
      ],
    }),
  );
  return server;
}

export async function startStdioServer(opts: PreflightMcpOptions = {}): Promise<void> {
  const server = createPreflightMcpServer(opts);
  await server.connect(new StdioServerTransport());
}
