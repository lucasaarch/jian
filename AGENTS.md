# Jian V2

Only two projects are active in this repository.

| Project | Package | Owns |
| --- | --- | --- |
| `apps/jian` | `@jian/app` | Electron, React, the Inspector, local gateway lifecycle and desktop storage |
| `apps/jian-gateway` | `@jian/jian-gateway` | Agents, tools, conversations, HTTP and streaming APIs, durable data and worker processes |

Read the applicable app's AGENTS.md before making changes. Work from the current checkout.
Do not import, re-export, link, bundle or load anything from V1, including `packages/ui`.
This applies to styles, build configuration, tests, fixtures and stories as well as runtime code.
Keep reusable UI in the new renderer. Do not add compatibility wrappers around retired modules.
If the owner requests historical research, use the old code only to understand behavior.

The apps communicate through the gateway API. Neither app may import the other's internals.
`@jian/protocol` is a generated boundary for the desktop. Its source is the gateway's route
schemas. Regenerate it from the root with `pnpm protocol:generate`. Never edit generated files.
Keep any shared tooling changes limited to supporting these two projects.

## Working agreements

- Write product copy, code, docs and fixtures in English. Use fictional data and synthetic secrets.
- Preserve the owner's uncommitted work. Do not stop the owner's app, use their live database for
  tests, send real messages or publish artifacts as part of verification.
- Treat gateway identity, tenant, agent and conversation as separate scopes. Check ownership at
  the point of use. Local, self-hosted and cloud connections can coexist in the same desktop.
- Give an agent only the tools and instructions available in that run. Update its built-in skills
  together with the behavior they describe.
- Keep migrations immutable and logs free of credentials, private content and raw payloads.
- Use Biome. Keep modules focused and explain invariants, units and failure cases in comments.

## Repository skills

Read the relevant guides in `.agents/skills/<name>/SKILL.md` before changing that area.

| Area | Guides |
| --- | --- |
| Electron, IPC, desktop integrations | `desktop-electron` |
| Renderer components, pages and interaction | `desktop-ui`, `ui-components`, `page-anatomy` |
| HTTP, protocol or database changes | `contracts-and-migrations` |
| Agent knowledge and tool availability | `built-in-skills` |
| Product writing and releases | `product-writing`, `release-notes` |

## Local work and verification

Use Node 24+ and the pnpm version pinned in the root manifest. Run from the repository root.
Use the root shortcuts or target one of the two apps. Run `pnpm check` for full local verification.

```sh
pnpm install --frozen-lockfile --filter jian --filter '@jian/app...' --filter '@jian/jian-gateway...'
pnpm --filter @jian/app dev
# For a separate server
pnpm --filter @jian/jian-gateway dev
```

Run the checks that cover the change before a push. For desktop work run Storybook locally
in Chromium without retries first, then with the CI arguments. Wait for interactions to finish
before accessibility checks. Fix the cause of flaky results. Keep accessibility checks enabled.

```sh
pnpm --filter @jian/jian-gateway typecheck
pnpm --filter @jian/jian-gateway test --maxWorkers=2
pnpm --filter @jian/jian-gateway build
pnpm protocol:check
pnpm --filter @jian/app typecheck
pnpm --filter @jian/app test:sync
pnpm --filter @jian/app build
pnpm --filter @jian/app test-storybook --maxWorkers=2
pnpm --filter @jian/app test-storybook --maxWorkers=2 --retry=1
pnpm --filter @jian/app build-storybook
pnpm exec biome check apps/jian apps/jian-gateway packages/protocol .github/scripts --error-on-warnings
```

Test durable behavior, access boundaries, concurrency, retries, cancellation, side effects and
OS-specific integrations. Avoid assertions about styling, wording, animation timing, private
implementation or internal call counts. Exercise real components and public APIs. Use disposable
PostgreSQL and Redis instances for integration tests. Report what was actually verified and what
could not run.

Commit, push, tag and release only on request. Use no AI attribution. After an authorized push,
confirm the remote commit and follow its CI checks through completion.
