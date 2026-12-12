# Jian Gateway (v2)

This package is the v2 self-hosted AI agent gateway. Keep all changes for this gateway inside
`apps/jian-gateway`. It is independent of the v1 gateway implementation. It does not use
`@jian/contracts` or `@jian/sdk`; HTTP request and response contracts belong to this gateway and
are defined with the endpoint that uses them.

## Architecture

Use a modest Clean Architecture with dependencies pointing inward:

```text
entry point / composition root
          ↓
platform adapters → core application → core domain
          ↑                ↓
          └──────── core ports
```

- **Domain** is the business language and rules: entities, value objects, domain policies, and
  invariants. It must not import Fastify, Drizzle, `pg`, Awilix, environment configuration, or
  platform adapters.
- **Application** contains use cases and orchestration. It coordinates domain rules through
  constructor-injected dependencies. It may depend on domain types and core-owned ports; it must
  not depend on infrastructure implementations or framework types.
- **Ports** are interfaces owned by the core that describe an external capability a use case needs
  or an application entry point exposes. A port describes behavior, not a library API or a
  concrete database table. Add an interface when a real boundary needs one; do not create an
  interface for every class.
- **Platform adapters** implement outbound ports and translate external input into application
  calls. Fastify, PostgreSQL/Drizzle, embedded PostgreSQL, model provider SDKs, plugin loaders, and
  channel transports belong here.
- **Composition root** is `src/main.ts`. It is the only normal place that knows concrete
  implementations and registers them in Awilix. Resolve the application entry point once here.

The core does not mean “domain only”: it contains domain rules, application use cases, and the
ports those use cases own. Platform contains implementations and framework-specific delivery
mechanisms. Keep HTTP route handlers thin: parse/validate the request, call an application use
case, and map its result to an HTTP response.

## Current layout and feature placement

```text
src/
  main.ts                         # composition root
  core/
    jian-gateway.ts               # application lifecycle/orchestrator
    graceful-shutdown.ts          # process signal coordination
    ports/index.ts                # gateway-wide lifecycle ports only
    runtime/                      # agent runtime use cases and domain
    skills/                       # built-in agent skills, one TypeScript file per skill
    llm/                          # model selection/use cases and domain
    plugins/                      # plugin catalog/use cases and domain
    channels/                     # channel use cases and domain
  platform/
    config/                       # Zod environment parsing
    database/                     # Drizzle schema and PostgreSQL adapter
    http/                         # Fastify server and route adapters
    observability/                # Process metrics and performance instrumentation
    runtime/                      # runtime-specific external integrations
    llm/                          # provider SDK adapters
    plugins/                      # plugin discovery/loading/execution adapters
    channels/                     # concrete channel transports
bin/                              # only operational commands, if one is needed
migrations/                       # immutable, ordered SQL migration history
```

For each feature, keep related files together in its `core/<feature>` and `platform/<feature>`
folders. As a feature grows, it may gain `domain/`, `application/`, and `ports/` subfolders inside
its core folder; do not create empty layers or duplicate the same hierarchy preemptively. Put a
feature-specific port next to the feature that owns it, for example `core/llm/ports.ts`. Use
`core/ports/index.ts` only for truly gateway-wide lifecycle contracts, not as a dumping ground.

Placement examples:

- Runtime request orchestration, run policies, and runtime domain types → `core/runtime/`.
- Model request use cases and model-selection rules → `core/llm/`; OpenAI/Anthropic/etc. SDK
  adapters → `platform/llm/`.
- Plugin capability contracts and catalog/use-case rules → `core/plugins/`; filesystem discovery,
  module loading, and execution adapters → `platform/plugins/`.
- Channel delivery/receive use cases and channel-independent rules → `core/channels/`; Telegram,
  WhatsApp, email, and other concrete transports → `platform/channels/`.
- Fastify plugins, route handlers, and HTTP-specific schemas → `platform/http/`.
- Drizzle tables, migration execution, PostgreSQL pool, and embedded Postgres lifecycle →
  `platform/database/`.
- Node performance hooks and process-level measurements → `platform/observability/`.

Define built-in agent skills in `src/core/skills/<skill-name>.ts` and register them in the
built-in catalog there. Only offer a skill on runs with the tools it describes.

## Dependency injection and lifetimes

- Use constructor injection. Awilix registrations and lifetime decisions stay in `src/main.ts`.
- Register process-wide resources such as the database and HTTP server as singletons, and close
  them through the gateway lifecycle/graceful shutdown.
- Do not resolve the Awilix container inside domain/application code or pass the container as a
  service locator.
- Do not implement class-level Singleton patterns. Let the composition root control instance
  lifetime.
- Prefer explicit factories for dependencies that need runtime parameters or asynchronous setup.

## Logging

- Application code uses the core `Logger` port; it must not import Pino or call `console` directly.
- `platform/logging/` owns the Pino adapter and its shared options. Fastify uses the same structured
  format, level, service name, and redaction rules for request logs.
- JSON log lines put the textual `level`, formatted `time`, and `msg` first, then structured fields.
- Log lifecycle transitions, external integration failures, and useful durations. Include structured
  context such as `signal`, `durationMs`, or `mode`; never log credentials, full connection URLs,
  prompts, or secret-bearing request bodies.
- Errors go in the structured `err` field so Pino can serialize stack traces. Flush the logger
  after graceful shutdown completes.

## Configuration and persistence

- Parse environment variables once with Zod in `platform/config/config.ts`; pass the validated
  config value through Awilix. Do not read `process.env` throughout the application.
- When `DATABASE_URL` is set, use that external PostgreSQL connection. Otherwise start the local
  embedded PostgreSQL cluster and persist it under the Jian user data directory for the host OS.
  `DATABASE_DIR` overrides that path. Keep connection selection inside the database platform
  adapter.
- Database tables and Drizzle row types describe persistence. They are not automatically API
  request/response types or domain entities.
- Define endpoint-specific validation and response schemas alongside the relevant route/application
  boundary. Do not globally export every Drizzle or Zod type.
- Keep migration files ordered and immutable after use. Add a new migration for later schema
  changes; do not rewrite an existing migration.

## HTTP and OpenAPI

- Fastify is the HTTP framework. Keep framework types in `platform/http/`.
- `@fastify/swagger` generates OpenAPI from route schemas. Register it before routes. Scalar serves
  the reference at `/reference`; do not add Swagger UI.
- Each route declares its own params, query, body, and response schemas. OpenAPI output must follow
  the actual endpoint contract, not the Drizzle model.

## Tests and commands

- Vitest is the test runner. Use `pnpm --filter @jian/jian-gateway test`, `test:watch`, and
  `test:coverage` from the repository root.
- Keep unit tests beside neither production modules nor generated output; put them under
  `apps/jian-gateway/tests/` with `*.test.ts` names.
- Add a test only when it protects a behavior that matters to an operator, caller, or another
  module. Never add tests just to raise coverage or assert private structure, internal call counts,
  or implementation choreography.
- Prefer behavior at a boundary: HTTP inputs/outputs, lifecycle guarantees, persistence,
  authorization, concurrency, delivery, and failure handling. Use a unit test when a rule has
  meaningful outcomes in isolation; use integration tests when the behavior depends on a real
  adapter. A test must make clear what user-visible or cross-module regression it prevents.
- Do not invent speculative tests for code that has no behavior yet. If a change adds no meaningful
  behavior, it may need no new test.
- Check the affected package with its typecheck/build commands. Do not run the entire repository
  check for a small gateway-only change.

## Code style

- English only in product code, messages, schemas, and examples. Use fictional names and synthetic
  credentials in examples/tests.
- Follow the repository Biome style: two spaces, single quotes, semicolons, and 100 columns.
- Keep modules focused. Avoid speculative abstractions and interfaces without a real boundary.
- Comments explain why a rule exists, what it guarantees, units, or traps; do not narrate the code.
