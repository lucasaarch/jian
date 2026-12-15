# Jian Gateway V2

The active apps are the gateway in `apps/jian-gateway` and the Electron app in `apps/jian`.
Keep gateway implementation here. Desktop consumes the generated `@jian/protocol` boundary.
Do not import another app's internals, `packages/ui`, or V1 code such as `@jian/contracts` or
`@jian/sdk`.

## Structure

- Put domain rules, use cases, and their ports in `src/core/<feature>/`. Keep Fastify, Drizzle,
  provider SDKs, and environment access in `src/platform/`. Define ports where a use case needs
  an external capability.
- Inject dependencies through constructors. Register concrete adapters and their lifetimes in
  `src/container.ts`. `src/main.ts` starts the gateway and wires process and desktop shutdown.
- Keep Fastify controllers in `src/platform/http/controllers/`. Declare Zod route schemas there
  or in `src/platform/http/schemas/`. Controllers translate HTTP input and output and call core
  use cases. OpenAPI comes from those schemas. Scalar serves it at `/reference`.
- Keep configuration in `src/platform/config/config.ts`. Application code uses the core logger
  port. Log structured errors and relevant lifecycle or operation context. Keep credentials,
  prompts, and secret-bearing headers or bodies out of logs.
- Read `contracts-and-migrations` when changing HTTP or persistence. Read `built-in-skills` when
  changing a tool, screen, or behavior an agent is taught. Built-ins live in `src/core/skills/`.

## Tenant isolation and replicas

- Use the authenticated `request.tenantId` from `src/platform/http/tenant-context.ts`. Carry
  tenant scope through use cases, repositories, and events. Scope queries, writes, and lookups by
  tenant even when a resource ID is globally unique. Local mode uses the local tenant. Cloud
  mode resolves a tenant from its bearer token. Provisioning has its own authentication.
- Standalone mode uses embedded PostgreSQL by default and an external server with `DATABASE_URL`.
  `DATABASE_DIR` controls the embedded data directory. Domain tables carry a non-null tenant ID
  except the tenant registry itself. Keep ordered SQL migrations in `migrations/` immutable.
- Replicas share PostgreSQL and use Redis leases to route a tenant to its current owner.
  Preserve authentication before forwarding, the single-hop limit, and the owner's ownership
  check in `src/platform/http/replica-routing.ts`. Machine-local routes under `/v1/local/` stay on
  the receiving host.
- Keep durable state and concurrency checks in PostgreSQL. Preserve cancellation and backpressure
  on streams and the saved-turn replay contract when changing admission or persistence. See
  `README.md` for replica setup and recovery.

## Verification

From the repository root:

```sh
pnpm --filter @jian/jian-gateway dev
pnpm --filter @jian/jian-gateway typecheck
pnpm --filter @jian/jian-gateway test
pnpm --filter @jian/jian-gateway test:integration
```

Vitest discovers `tests/**/*.test.ts`. Test observable behavior such as authorization, tenant
isolation, persistence, concurrency, stream delivery, and recovery. Use real adapters when the
guarantee depends on them. Skip tests that assert private structure, call counts, or coverage
alone. The integration suite starts a temporary embedded PostgreSQL. Set `TEST_DATABASE_URL`
for the external PostgreSQL case and `TEST_REDIS_URL` for the replica suite. Use the checks that
cover the change and report any relevant checks that did not run.

Use English in product code and examples, fictional names, and synthetic credentials. Follow
Biome. Write comments for the reason behind a rule, its guarantee, units, or a trap.
