# AI architect and MCP server

## Principle

The model proposes, the simulator judges, a human approves. LLM-only architecture tools produce confident diagrams;
Preflight's agent can only state numbers that came out of a tool call, and its submission is re-verified
independently before it is shown.

## The architect (`packages/agent`)

- **Model**: Claude Opus 5.5 (`claude-opus-5-5`), adaptive thinking (always on for this model), `effort: high` by
  default (`--effort medium` is cheaper for simple requests).
- **Loop**: the Anthropic TypeScript SDK tool runner (`client.beta.messages.toolRunner`) with `stream: true`,
  `thread: false` and `max_iterations: 40`. Tools are `betaZodTool`s with `eager_input_streaming` (large YAML inputs
  stream as generated); the runner validates every input against its Zod schema before running it.
- **Safety nets**: streams are checked for `max_tokens` cut-offs and refusals each turn; unparseable streamed tool
  input is re-issued (at most twice); API errors are not retried by the agent (the SDK already retries).
  Server-side refusal fallbacks are on (`betas: ["server-side-fallback-2026-07-01"], fallbacks: "default"`); turn
  them off with `--no-fallbacks`.
- **Caching**: the system prompt (workflow + spec format) is marked `cache_control: ephemeral`, so tool definitions
  and instructions are cached across the many turns of a session.
- **Workflow enforced by the prompt**: list components → 2–3 genuinely different candidates with SLOs and
  stress/failure scenarios → validate → analyze → review (apply fixes) → optimize → Monte Carlo → `submit_design`
  with an ADR. Tool errors come back as `ERROR: …` text so the model can fix its YAML.
- **Verification**: after submission Preflight recomputes cost ranges, SLO pass rates, peak utilisation and review
  scores itself and ranks the candidates (Pareto cost vs risk).

Credentials: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or an `ant auth login` profile. A design session is a few
dozen turns with large inputs, so it costs real money; the CLI prints token usage and cache reads at the end.

```bash
preflight design --file requirements.md --out designs/payments --effort high --runs 12
```

The studio exposes the same agent at `POST /api/agent` (server-sent events: status, text deltas, tool calls,
results, final candidates). The server binds to 127.0.0.1 and refuses cross-origin requests so other websites
cannot spend your key.

## MCP server (`packages/mcp`)

```bash
claude mcp add preflight -- npx tsx /path/to/repo/apps/cli/src/main.ts mcp
```

Tools: `list_component_types`, `describe_component_type`, `validate_architecture`, `analyze_architecture`,
`simulate_architecture`, `review_architecture`, `optimize_architecture`, `blast_radius`, `capacity_runway`,
`generate_artifacts`, `diff_architectures`, `import_existing_platform`. Spec tools accept `spec_yaml` or
`spec_path` (paths are confined to the server's working directory). Resources: `preflight://catalog` (behaviour
models), `preflight://products` (320 named products), `preflight://schema`, `preflight://examples/*.yaml`. Prompt:
`design_architecture`. `list_component_types` lists the products of each model, so agents can design with the
vendors you actually use.

Typical use in a coding agent: "before you change the Kafka partition count in this Terraform, update
`architecture/payments.preflight.yaml` and run `diff_architectures` against main".
