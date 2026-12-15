---
name: ui-components
description: Use when adding or changing components, styles, or stories in apps/jian/src/renderer.
---

# UI components

- Keep each renderer source file under 600 lines. Split a growing feature by
  responsibility and keep feature-only components with the feature. Reuse
  `components/ui` for common interactions and surfaces.
- Keep rendering and event bindings in components. Move state transitions and
  effects to hooks and deterministic calculations to plain functions.
  Subscriptions and pending work need cleanup. Isolate fast-changing state
  such as a live stream so surrounding controls can stay stable.
- Keep query keys and mutations in `queries`, gateway HTTP calls in `api`,
  and shared client state in `stores`. Select the state each component needs.
- Keep colocated CSS small. Use the tokens in `styles.css` and preserve the
  stylesheet's import order when extracting styles.

## Storybook

Put `*.stories.tsx` next to the component. Reuse the preview's theme and providers,
use synthetic data, and mock the gateway or preload boundary when needed. Add
stories for useful variants, meaningful states, or interactions.

Assert observable behavior such as keyboard navigation, focus, submission,
or recovery. Use accessible roles and names to find controls. Skip assertions
that only freeze styling, layout, or static copy. When an interaction closes an
overlay, capture its element before closing and wait for it to leave the DOM
before the play function finishes and the accessibility scan starts. Use the
pattern in `components/providers/ProviderConnectDialog.stories.tsx`.

Run `pnpm --filter @jian/app test-storybook` for interaction and accessibility
checks and `pnpm --filter @jian/app build-storybook` when changing the catalog
or its configuration. Install the test browser with
`pnpm --filter @jian/app storybook:install-browser` if needed.
