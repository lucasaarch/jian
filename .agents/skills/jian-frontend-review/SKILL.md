---
name: jian-frontend-review
description: Review and fix an existing Jian Desktop page, component, or feature end to end. Use for a focused audit of visual consistency, component reuse, interaction behavior, or renderer maintainability in apps/jian.
---

# Review Jian frontend

## Trace the user flow and find its reference

Define the surface and user paths covered by the review. Start at the entry point people use, such as `apps/jian/src/renderer/components/workspace/WorkspaceContent.tsx` for a workspace route. Follow the rendered components, their hooks, and any queries, mutations, or navigation through to the visible outcome. Include alternate entry points or caller variants when they exercise the same behavior.

Use [Jian frontend](../jian-frontend/SKILL.md) to pick the closest shipped reference and find its primitives and Stories. Render the target and reference at comparable content widths. Compare page structure, heading and action placement, filters, row density, spacing, and empty or error states. Exercise narrower layouts and applicable themes when they could change the outcome. For example, compare **Agent → Skills** with **Customize → Skills** while preserving agent-scoped controls and data.

## Fix consistency, behavior, and structure

- Walk the states the feature actually supports, including loading, failure and recovery, pending mutations, and permissions. Check keyboard and focus behavior around selectors, rows with independent controls, and overlays. Trace stale or duplicated state to its owner when returning to a page or switching context makes it visible.
- Look for one-off layouts, controls, and dialogs that duplicate an established interaction. Reuse the existing primitive or extract the common interaction when it has a concrete reuse case. Verify affected callers when changing a shared component. Keep feature data and actions with their owners.
- Apply [Jian code readability](../jian-code-readability/SKILL.md) to substantial branches, effects, and repeated rules. Split distinct responsibilities into smaller components, hooks, or helpers where doing so makes the flow easier to trace.

Fix confirmed issues in scope and preserve existing behavior that callers rely on. Use the selected reference to resolve routine visual differences. Follow the visual decision guidance in Jian frontend when the repository offers multiple materially different directions.

## Verify the changes

Repeat the affected flows from their normal entry point and compare the rendered result with the reference. Create or update Stories for affected components and run the relevant Storybook checks using [Jian testing](../jian-testing/SKILL.md). Add automated assertions only for meaningful behavior. Run `pnpm --filter @jian/app typecheck` for renderer code changes. Report the problems fixed, the checks run, and any flows you could not verify.
