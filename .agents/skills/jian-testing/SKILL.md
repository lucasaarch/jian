---
name: jian-testing
description: Write or review behavior tests in Jian Desktop and Gateway. Use for renderer Stories, Storybook interactions, Vitest, and service integration tests.
---

# Jian testing

Test what a user, caller, or downstream service relies on. Cover a success path and any meaningful regression, failure, or recovery the change introduces. Choose the smallest boundary that proves the outcome. Keep fixtures synthetic.

Assertions are for behavior only. Exclude visual snapshots, screenshot comparisons, CSS classes, colors, spacing, layout, incidental copy, and internal call counts. Use accessible names to locate controls and assert what happens when they are used. Review the appearance by rendering it separately with [Jian frontend](../jian-frontend/SKILL.md).

## Desktop

- Create a colocated `*.stories.tsx` for a new renderer component. Update an existing Story when it already covers the changed component. Use the smallest meaningful composition for a component whose behavior depends on its parent.
- Use Stories to show useful variants such as an empty list, an active selection, or a pending action. Add a `play` test only when there is observable behavior to protect, such as keyboard selection, an enabled switch, a disabled action while saving, or retrying a failed request.
- Render the actual components and mock at the gateway or preload boundary. When closing an overlay in a Story, wait for it to leave the DOM before Storybook runs accessibility checks.
- Run `pnpm --filter @jian/app test-storybook --maxWorkers=2 <story-filter>` from the root. Use `pnpm --filter @jian/app test:sync` for desktop synchronization and host logic suited to Node tests.

## Gateway

- Use Vitest in `apps/jian-gateway/tests`. Test the public behavior that matters for the change, such as tenant isolation, durable state, retry safety, duplicate delivery, cancellation, or an OS-specific contract. Use a real adapter and a disposable service when the guarantee depends on PostgreSQL, Redis, or the operating system.
- Run `pnpm --filter @jian/gateway test <test-filter>` for focused checks. Run `pnpm --filter @jian/gateway test:integration` for the database integration suite. Use disposable `TEST_DATABASE_URL` and `TEST_REDIS_URL` targets when checking external database or replica behavior.
