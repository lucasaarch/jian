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

## Desktop proxy

Mark a gateway operation with `x-jian-desktop: gateway` to expose it through
the Electron protocol, or `x-jian-desktop: local` to limit it to the built-in
gateway. Unmarked operations are not forwarded, and internal endpoints cannot
be opted in. Path parameters need an enum or an anchored pattern; the proxy
matches each parameter within one segment. Add `x-jian-desktop-head: true` only
when a GET operation explicitly needs a HEAD probe. Use `x-jian-desktop-media`
for the image or audio operations that may return inline binary content.

Regenerate the protocol after changing a marked operation. The app consumes the
generated policy; it never derives permissions from a connected gateway's own
OpenAPI document.
