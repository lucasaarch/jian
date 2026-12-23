---
name: design-system
description: Use before designing, implementing or reviewing Jian UI on desktop or web. Choose surfaces, select density, button tone, form layout and popup placement from the Jian design manual. Apply ChatHistory, Overlay and CodeBlock styling to new work and refactors, including Providers and Defaults.
---

# Jian design kit

Read the [decision manual](../../../docs/design-system.md) first. Use the
[glass kit](../glass-kit/SKILL.md) for primitives and [page anatomy](../page-anatomy/SKILL.md)
for the page shell. Follow [UI components](../ui-components/SKILL.md) and
[desktop and web](../desktop-and-web/SKILL.md) for implementation.

## Before coding

- Identify the task, the scope being edited and the actual save behavior. Preserve the user's
  requested fields, order and interactions. When porting an older screen, inspect its source.
  Apply current styling unless the user requests a literal visual copy.
- Pick the nearest approved pattern. Use composer for a compound input, Files changed for a
  repeated list, user bubble for quiet content, subagent card for a two-line summary and
  composer popups for temporary choices. Use Overlay and CodeBlock directly for their jobs.
- Decide which element owns the frame. Choose density by task and emphasis by consequence.
  Follow the manual's [action](../../../docs/design-system.md#actions) and
  [select](../../../docs/design-system.md#choosing-a-select) tables. For Settings, compare both
  Providers and Defaults recipes before picking a layout.
- Inspect actual props and shared styles. Use a kit variant. When one is missing, fix the
  shared primitive and check another consumer. Avoid local height, corner and color patches.

## Before delivery

1. Compare the rendered UI with the reference at the same scale. Measure row heights, edges,
   gaps and radii. Look for a second frame, uneven emphasis and changes in width on selection.
2. Check each select and popover on both halves of the viewport. Right-side triggers open
   left and left-side triggers open right. Exercise search, long labels and a visible scrollbar.
3. Run the [review checklist](../../../docs/design-system.md#review-before-delivery).
   Check loading, errors, keyboard focus and transitions in the actual flow. Report the
   reference, checks performed, intentional differences and any unverified state or host.

Use the running app or an isolated story with real components and synthetic data. Leave the
owner's app running. For Storybook, run `pnpm --filter @jian/ui storybook` and then
`node .agents/skills/design-system/scripts/check-story.mjs <story-id> 6006` in another terminal.
Find the ID in `/index.json`. Inspect the temporary PNGs for both themes and widths.
The helper flags common overflow and page errors. Exercise interactions separately.
