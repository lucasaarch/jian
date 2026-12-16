# Jian V2

## Repository scope

| Project | Workspace package | Owns |
| --- | --- | --- |
| [Jian Desktop](apps/jian) | `@jian/app` | Electron main and preload, the React renderer, the Inspector, and the local gateway lifecycle |
| [Jian Gateway](apps/jian-gateway) | `@jian/gateway` | Agents, conversations, tools, channels, HTTP and streaming APIs, jobs, and persistence |

These are the two active projects. Keep reusable UI in the Desktop renderer. Do not import, re-export, bundle, or depend on `packages/ui` or Jian V1 code, styles, assets, or tooling. Use a legacy checkout only as a behavioral reference when the task calls for it.

Desktop and Gateway communicate through the Gateway API. Keep their internals private to each app. [`@jian/protocol`](packages/protocol) holds the generated client and Desktop route metadata. Update the Gateway route schemas and run `pnpm protocol:generate` when the exported contract changes. Verify the generated output with `pnpm protocol:check`.

## Development skills

Read the skills that match the task before editing. Use both review skills when a requested review spans Desktop and Gateway.

| Task | Skill |
| --- | --- |
| Build or change renderer pages, layouts, or components | [jian-frontend](.agents/skills/jian-frontend/SKILL.md) |
| Review and fix an existing Desktop page, component, or flow | [jian-frontend-review](.agents/skills/jian-frontend-review/SKILL.md) |
| Review and fix an existing Gateway module, endpoint, job, or flow | [jian-gateway-review](.agents/skills/jian-gateway-review/SKILL.md) |
| Change implementation logic or refactor for maintainability | [jian-code-readability](.agents/skills/jian-code-readability/SKILL.md) |
| Add or update Stories or behavior tests | [jian-testing](.agents/skills/jian-testing/SKILL.md) |

## Working agreements

- Find the closest existing implementation before editing. Match established UI patterns, reuse components for equivalent interactions, and keep feature-specific data and actions in the feature. Validate visual consistency in the rendered UI.
- Write for human maintainers. Keep the main flow readable, extract distinct responsibilities, and reuse helpers for rules that should change together. Explain important invariants and decisions in short comments. Use English for code, product copy, repository docs, and fixtures.
- Have a separate subagent review each completed Jian implementation before reporting it done. Use [jian-code-readability](.agents/skills/jian-code-readability/SKILL.md) and the relevant development skills, then address the findings and rerun the affected checks.
- Declare and export a feature's model tools from its `tools.ts`. Use the runtime's `defineTool` for Gateway handlers and Desktop Inspector commands. Keep application operations and transport details in the modules that own them.
- Preserve existing data and the contracts callers rely on. Check scope and ownership where the Gateway reads, writes, or emits data. For stateful operations, account for retries, concurrent work, and partial failure where applicable. Add new migrations for schema changes and verify upgrades against representative existing data.
- Prefer typed PostgreSQL columns for structured data, especially fields used in filters, joins, ordering, indexes, or constraints. Reserve `jsonb` for payloads with a genuinely variable shape, such as external documents read and written as a unit.
- Generate database migrations from the schema definitions. In the Gateway, edit `apps/jian-gateway/src/schema.ts` first and run `pnpm --filter @jian/gateway db:generate`. Review the generated SQL, snapshot, and journal together. Never create a standalone migration by hand.
- Keep agent protection modes to Auto and Full Access. In Auto, evaluate actions in the context of the user's request and return a rejected tool result when the GuardRail blocks a call. Keep bundled agent instructions aligned with the tools and behavior they describe.
- Use synthetic fixtures and disposable services for verification. Keep credentials and private content out of logs, tests, and examples. Preserve the user's working changes and keep edits scoped to the task.

## Local verification

Run commands from the repository root with Node 24 or newer and the pnpm version pinned in [`package.json`](package.json). Install with `pnpm install --frozen-lockfile`. Use `pnpm dev` for Desktop or `pnpm dev:gateway` for a standalone Gateway.

- Run the checks that cover the change before pushing. Use `pnpm check` for the full local suite and [the CI workflow](.github/workflows/ci.yml) for platform-specific commands and settings.
- For renderer changes, add colocated Stories for new components and update affected Stories. Run the affected tests locally with `pnpm --filter @jian/app test-storybook --maxWorkers=2 <story-filter>`. Use `pnpm test:storybook` for the full Storybook suite.
- For Gateway behavior, exercise the affected entry point with disposable services when needed. Run `pnpm --filter @jian/gateway typecheck` and `pnpm --filter @jian/gateway build` to validate the package.
- Assert stable behavior at the component or caller boundary. Check layout, colors, spacing, and incidental copy through rendered review. Exercise real PostgreSQL, Redis, or OS adapters on disposable targets when the behavior depends on them.

Report what you verified and any relevant checks you could not run.
