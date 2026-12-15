# Jian Electron

This app owns the Electron shell and the React renderer for Jian. Use
`.worktrees/core-rust/apps/jian` as the reference when porting its UI.
Keep the visual structure and behavior of the source. Adapt host calls
to Electron and map data through `@jian/protocol` where the v2 gateway
contract differs. Product code, examples, and UI copy are in English.

## Renderer

- The V2 desktop owns its components, hooks and styles. Keep them in
  `src/renderer` and use the local UI primitives. Keep the legacy shared
  UI package out of both the app and its stories.
- Build screens by composing small components with a clear purpose. Reuse
  existing primitives before introducing new ones. Keep reusable pieces in
  `src/renderer/components` and place pieces specific to a feature beside it.
- Keep rendering and event bindings in components. Move state transitions,
  subscriptions, effects, and reusable behavior to hooks. Put deterministic
  formatting and calculations in plain functions. Each hook owns its cleanup.
- Use TanStack Query for gateway data, fetching, mutations, and invalidation.
  Use Zustand for shared client state, with selectors for the slice a
  component needs. Keep temporary form or interaction state local.
- Keep Electron APIs out of presentational components. Use the typed preload
  bridge for host capabilities and keep browser, Electron, and gateway code
  at their respective boundaries.
- Use the theme tokens in `src/renderer/styles.css` for colors, focus states,
  and surfaces. Support light, dark, and system preferences through the theme
  store. Keep the storage key and default theme in sync with `theme-init.js`.

## Storybook

- Add stories for reusable components when their variants, meaningful
  states, or interactions benefit from being developed in isolation.
  Keep each story beside its component.
- Keep the app root, screens, hooks, and data adapters out of the catalog.
  Use synthetic data and mock only the boundaries a component needs.
- Use the same theme and providers as the renderer. Check interactive and
  accessible behavior in a story when it protects a real component contract.

## Assets and checks

- Keep the Jian mark and provider logos faithful to the reference. Use the
  original Tauri ICNS on macOS and ICO on Windows, and the sized PNG set on
  Linux. Keep the window icon in sync with the packaged icon.
- Run checks for the files touched. The package has `typecheck`, `build`,
  `build-storybook`, and `test-storybook` commands. Run the Storybook
  checks when changing its configuration or its stories.
