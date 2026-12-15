---
name: desktop-ui
description: Use before building or changing Jian V2 renderer UI. Reuse the Electron app's own primitives, tokens, and interaction patterns.
---

# Desktop UI

Start in `apps/jian/src/renderer/components/ui` and find an existing V2 screen
that handles the same interaction. Compose local primitives. Add common behavior
or variants to the primitive when multiple surfaces need them.

| Need | Local primitive |
| --- | --- |
| Text action or icon-only toolbar action | `Button` or `ToolbarButton` with a label |
| Input, search, or choice | `InputField`, `SearchField`, `Select`, `Segmented`, `Switch` |
| Page, section surface, or empty state | `Page`, `Card`, `EmptyState` |
| Dialog or destructive confirmation | `Overlay`, `OverlayActions`, `DeleteConfirmationDialog` |
| Row menu, tooltip, or command palette | `RowContextMenu`, `Tooltip`, `Palette` |

- Use the semantic colors, surfaces, borders, and radii in `styles.css`.
  Check both themes and keep the startup defaults and storage key in
  `public/assets/theme-init.js` in sync with the theme store.
- Use the round `ToolbarButton` for a bar's icon actions and group overflow in
  one menu. Keep controls clickable inside draggable window chrome.
- Use `Overlay` for modal interactions and `OverlayActions` for form or page
  dialog actions. Reuse its focus and close behavior. A surface that covers
  the native browser must be recognized by
  `components/workspace/browser/useBrowserViewport.ts`. Existing modals and
  menus are detected by their semantics or `data-native-page-cover`.
- Respect reduced motion. Preserve keyboard behavior and the accessible name
  of each control. For page layout, use the `page-anatomy` skill.
