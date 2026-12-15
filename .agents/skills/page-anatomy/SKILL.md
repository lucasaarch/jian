---
name: page-anatomy
description: Use before adding or changing a workspace screen in the Jian V2 Electron renderer.
---

# Page anatomy

Paths below are relative to `apps/jian/src/renderer`.

## Navigation

- Render the screen in `components/workspace/WorkspaceContent.tsx` within
  `WorkspaceShell` and `WorkspacePages`. The shell owns the sidebar, window
  toolbar, and conversation inspector. Settings and Customize have their own
  sidebar navigation in `WorkspaceSidebar`.
- Represent a new destination in `lib/workspace/places.ts`. Navigate with
  `hooks/workspace/useWorkspaceNavigation.ts` and use the destination key to
  distinguish pages that must remount. Check the appropriate sidebar and
  `components/palettes/pageEntries.tsx` when adding a discoverable destination.
- For a detail screen that belongs to a list, use the app's navigation and pass
  `outer` to `Page` for the parent link. Keep modal dialogs for modal actions.

## Layout

Use `components/ui/Page.tsx` for the shared title, column width, scroll
container, and sticky toolbar. Place whole-page actions in the heading's
`actions` slot and list controls in `toolbar`: search first, then filters, then
the action that adds an item. Keep content aligned to the shared column and use
`Card` for grouped details. Show loading, empty, and error states in that same
column. Follow `components/customize/PluginsPage.tsx` for a searchable list.

Verify the affected navigation and interactions. Review the rendered page in
both themes and at a narrow window size for wrapping, clipping, and scrolling.
