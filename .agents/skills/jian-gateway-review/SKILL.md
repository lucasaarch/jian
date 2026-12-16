---
name: jian-gateway-review
description: Review and fix an existing Jian Gateway module, endpoint, job, or feature end to end. Use for a focused audit of contracts, state and side effects, deployment behavior, or maintainability in apps/jian-gateway.
---

# Review Jian Gateway

## Trace the operation from its caller

Identify the public behavior and the entry points in scope, such as an HTTP route, agent tool, channel event, or scheduled job. Start from the actual registration or caller. Follow the inputs, validation, scope, core operation, storage and other adapters, and the result or event the caller observes. Read neighboring implementations and relevant tests to identify the conventions and guarantees the feature depends on.

When the feature crosses an app boundary, read the consumer and check the contract it uses. For HTTP, start with the relevant route registration and consult `apps/jian-gateway/src/platform/http/tenant-context.ts` when the operation depends on tenant context. Follow ownership checks through reads, writes, and emitted events where applicable.

## Fix confirmed issues

- Check supported inputs, existing persisted data, defaults, and how failures reach callers. For streamed or background work, follow progress and terminal states through completion, failure, and cancellation. Check that logs can help diagnose failures and keep secrets and private payloads out of new log output.
- For operations with side effects, check what happens when a step fails after an earlier write or send, a request is retried, or workers overlap. Trace transactions, deduplication, leases, and cleanup where they control the outcome. For replica-sensitive work, follow routing and ownership through `src/platform/http/replica-routing.ts` and `src/platform/redis` as applicable. Verify local and multi-replica paths when the change affects both.
- For schema changes, consult the migration journal under `migrations/meta`. Verify the upgrade path with representative existing data and confirm that fresh initialization still works. For host-dependent behavior, exercise the affected OS or adapter when available.
- Apply [Jian code readability](../jian-code-readability/SKILL.md) to long flows, dense branches, and duplicate rules. Reuse existing core logic and adapters where their semantics match. Keep operation order and error handling visible when extracting helpers.

Correct the cause within the reviewed feature. Preserve public contracts through refactors and check existing consumers when a bug fix changes an observable result.

## Verify the changes

Verify the affected behavior through the closest real entry point. Use [Jian testing](../jian-testing/SKILL.md) for targeted Vitest checks and disposable services when a guarantee depends on PostgreSQL or Redis. For code changes, run `pnpm --filter @jian/gateway typecheck`. If the public HTTP schema changes, regenerate and verify the protocol with `pnpm protocol:generate` and `pnpm protocol:check`. Report the issues fixed, checks run, and any deployment modes or failure paths you could not verify.
