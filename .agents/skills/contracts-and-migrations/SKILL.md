---
name: contracts-and-migrations
description: Use when changing a Jian V2 HTTP route, its request or response, or its PostgreSQL schema.
---

# Contracts and migrations

## HTTP and desktop

1. Change the Zod route schemas in `apps/jian-gateway/src/platform/http/controllers/` and, where
   shared, `src/platform/http/schemas/`. Declare the parameters, query, body, responses, and
   operation metadata that apply. HTTP schemas describe the wire contract. Drizzle types
   describe storage.
2. For tenant routes, use the authenticated request context from `tenant-context.ts`. Pass the
   tenant through to repositories and test missing authentication and cross-tenant access.
   Preserve streaming behavior and replica routing when changing these endpoints.
3. For an operation Desktop should forward, set `x-jian-desktop: gateway` or
   `x-jian-desktop: local` for the built-in gateway only. Give each path parameter an enum or
   anchored pattern. Use `x-jian-desktop-head` and `x-jian-desktop-media` when the operation
   requires a HEAD probe or inline media. See `packages/protocol/README.md`.
4. Run `pnpm protocol:generate` from the repository root. It exports OpenAPI offline from the
   production controllers and regenerates the client, types, and desktop proxy policy. Commit
   generated changes with their source change when asked to commit. Never hand-edit generated
   output. Run `pnpm protocol:check` to detect drift. Desktop imports the public
   `@jian/protocol` exports.

## PostgreSQL

- Update `apps/jian-gateway/src/platform/database/schema.ts`. Generate the next migration with
  `pnpm --filter @jian/jian-gateway db:generate`. Drizzle uses
  `apps/jian-gateway/drizzle.config.ts` and writes to `apps/jian-gateway/migrations/`.
- Review SQL against data already on disk. For a custom migration, keep its ordered tag and
  increasing timestamp in `migrations/meta/_journal.json` and keep the schema and Drizzle
  metadata aligned. Add a new migration for corrections to published migrations.
- Preserve tenant ownership in backfills, constraints, relationships, and repository queries.
  Check durable writes for concurrent requests and retries. Replicas share PostgreSQL, and the
  database adapter uses an advisory lock to serialize migrations.
- Run `pnpm --filter @jian/jian-gateway test:integration` for schema and repository changes.
  It starts a temporary embedded database. Set `TEST_DATABASE_URL` to also run the external
  database case. Run affected replica tests with `TEST_REDIS_URL` when changing replica behavior.
