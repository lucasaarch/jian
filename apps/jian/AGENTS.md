# Jian desktop

`apps/jian` (`@jian/app`) owns the V2 Electron shell and React renderer. Its gateway
is `apps/jian-gateway`. Use the app's own components, hooks, styles, and assets.
Use generated `@jian/protocol` for the gateway contract. Do not depend on V1 apps
or libraries, including `packages/ui`, or on code in worktrees. Product code,
examples, and UI copy are in English.

## Boundaries

- Read `desktop-electron` for the main process, preload, native browser, or gateway
  transport. Route host capabilities through the typed preload bridge.
- Keep HTTP adapters in `src/renderer/api` and TanStack Query keys, options, and
  invalidation in `src/renderer/queries`. Scope gateway data to its connection.
  Use Zustand selectors for shared client state and component state for local
  interactions. Give subscriptions and effects an owner and cleanup.
- Read `desktop-ui` and `ui-components` for renderer work, and `page-anatomy`
  when adding or changing a workspace screen. Use local primitives from
  `src/renderer/components/ui` and tokens from `src/renderer/styles.css`.

## Stories and checks

- Keep stories beside the component. Use synthetic data, the renderer theme
  and providers, and mocks at the boundaries the story exercises. Use a small
  harness for multi-component behavior.
- Test behavior through semantic controls and observable outcomes. Avoid
  CSS, layout, snapshot, and static copy assertions. In a play function that
  closes a dialog, menu, or other overlay, wait for its captured element to
  unmount before Storybook runs its accessibility scan.
- From the repository root use `pnpm --filter @jian/app dev`. For targeted
  checks use the package's `typecheck`, `test:sync`, `build`,
  `build-storybook`, or `test-storybook` scripts as applicable.
  Storybook runs in Chromium and the Electron host needs its own verification.
  Keep the owner's running app open and report checks you did not run.
