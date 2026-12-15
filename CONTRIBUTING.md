# Contributing to Jian

Keep changes focused and preserve the product's security boundaries. Product text and repository
instructions are written in English. Use synthetic credentials and data in tests and examples.

## Set up

Use Node.js 24 or newer and pnpm 11.9.0. Install dependencies with `pnpm install`.

- `pnpm dev` starts the desktop app.
- `pnpm dev:gateway` starts the gateway separately.

## Code and tests

- Desktop and shared panel code live in `apps/jian`.
- Gateway API and runtime code live in `apps/jian-gateway`.
- Shared HTTP contracts are generated in `packages/protocol`. Update the gateway schemas, then run
  `pnpm protocol:generate`. Use `pnpm protocol:check` to verify generated output.
- Published database migrations are immutable. Add a new migration for each schema change.
- Keep authorization, tenant isolation, persistence, concurrency, delivery, and failure behavior
  covered where external effects are involved.

Run the checks relevant to your change. The complete local checks are:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm protocol:check
pnpm test:storybook
```

Gateway persistence tests need a disposable PostgreSQL database configured with
`TEST_DATABASE_URL`. Report checks you could not run and why.

## Pull requests

Describe the user-visible effect, important implementation decisions, and validation performed.
Review the complete diff for unrelated changes, generated artifacts, and sensitive data. Do not
include AI attribution in commits or pull requests.

For a suspected security vulnerability, follow [SECURITY.md](SECURITY.md) and avoid public reports.
