# Jian Gateway protocol

TypeScript SDK and named types generated with `@hey-api/openapi-ts` from
the `apps/jian-gateway` OpenAPI document.
The production routes are registered offline during generation. The
generator does not start the gateway, PostgreSQL, or an OAuth flow.

- `pnpm protocol:generate` regenerates `src/generated/`.
- `pnpm protocol:check` compares a fresh generation with the tracked files.
- Import named operations such as `createAgent`, their types such as
  `CreateAgentData`, and `LlmStreamEvent` from `@jian/protocol`.
- Use `@jian/protocol/client` to create a Fetch client configured for a host.
