# Jian Gateway protocol

TypeScript types generated from the `apps/jian-gateway` OpenAPI document.
The production routes are registered offline during generation. The
generator does not start the gateway, PostgreSQL, or an OAuth flow.

- `pnpm protocol:generate` regenerates `src/generated.ts`.
- `pnpm protocol:check` compares a fresh generation with the tracked file.
- Use `paths` for HTTP endpoint types and `components['schemas']['LlmStreamEvent']`
  for SSE data frames.
