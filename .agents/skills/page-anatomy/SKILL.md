---
name: page-anatomy
description: Use when adding or changing a Jian screen, including agent pages, app settings and workspace navigation. Covers page layout, routing and specialized workspace exceptions.
---

# Page anatomy

Start with the [design system](../../../docs/design-system.md) and [glass kit](../glass-kit/SKILL.md).
Use `packages/ui/src/kit/page-layout.tsx` for standard screens. Preserve the full canvas in
Memories and the chat history in Learning.

## Where a screen lives

- Agent pages open beside the sidebar. Follow `AgentItemPage`, `agentItemsPath` and
  `agentItemsAt` in `lib/navigation.ts`. Check `app/agent-edit-menu.tsx`,
  `app/agent-breadcrumbs.tsx`, `app/agent-items-screens.tsx` and `app/chats.tsx`.
  Verify the phone title, selected navigation state and direct entry.
- Keep desktop routing in `apps/desktop/src/renderer/app.tsx` and web routes under
  `apps/web/app/(workspace)/agents/[profileId]/` in sync for agent screens.
- Use `useNoInspector()` for screens without a conversation. App Settings uses `Page` and
  `SettingsLayout`. Agent Defaults stays inline. Edit agent opens a form in `Overlay`.

## The page

```tsx
<div className="flex h-full min-h-0">
  <PageBody labelledBy="x-title">
    <PageHeading id="x-title" title="X" description="One line of what it is." />
    <PageToolbar>
      <SearchField label="Search x" className="min-w-44 flex-1" … />
      {/* Segmented, FilterSelect… */}
      <Action tone="outline" size="field" …>
        <Plus size={14} aria-hidden="true" />
        New x
      </Action>
    </PageToolbar>
    {/* sections */}
  </PageBody>
  {/* dialogs */}
</div>
```

- **One width.** `PageBody` is 60rem at most on every screen, rows, forms, cards or a table.
  Never pass a width of your own or wrap the content in another `max-w-*`.
- **The heading** is the title and its one line. What acts on the whole screen without adding
  to it (Refresh, settings) sits at its right: `Action tone="outline" size="field"`, or
  `iconButton`s with a `HoverTip`. Never patch a size with `className="h-8"`. No bar of tools at the window's top
  (`ScreenHeader`): that is only for a document open full size, as an Artifact is.
- **The toolbar scrolls with the page.** Put the search first, taking the room left, then filters
  and actions (New schedule, New folder, Import, Create). Use the same outline actions at the
  right end. A settings page's own search belongs here too, below the heading.
- **Scroll to top.** `PageBody` draws a round "Scroll to top" button at the bottom right of the
  page once it is scrolled about a heading's height (96px), and hides it again at the top. It is
  the kit's `FloatButton`, the same piece as the chat's way back to the latest message, so a
  screen adds nothing for it. Keep the bottom room (`pb-14`) on `PageBody`'s inner column, not on
  the scroller: the button's sticky box stops at the scroller's padding.
- **Sections**: a `SectionHeading` over a `surfaceCard`, or a `SettingsGroup`. A list is a card
  with `divide-y divide-glass-edge overflow-hidden`, each row a full-width button `px-4 py-3`
  that hovers `bg-glass-press`. A table lies in a card too (`@container overflow-hidden`), its
  outer cells inset `pl-4`/`pr-4`.
- **Empty, loading and failed** are in the same column: a `surfaceCard` paragraph
  (`px-4 py-3 text-[13px] text-muted`), a `SkeletonRegion` of cards, an alert with Try again.

## One item open

A list whose item opens in full (a schedule, an Artifact) opens it on the same screen, not in a
dialog or a side list:

- The open one is in the address as a query (`?schedule=id`, `?schedule=new`), read with
  `useSearchParams`, so the browser's back and a link both work.
- Opening pushes; closing goes `router.back()` when this page pushed it, else
  `router.replace(xPath)`. Copy `open`/`close` from `app/schedules/schedules-screen.tsx`.
- Use the agent breadcrumb for nested destinations. Where the heading owns back navigation,
  use `onBack` and `backLabel` naming the list.
- An id no longer listed (deleted meanwhile) shows the list.

For skill and connector details, follow `skillPath` and `connectorPath`. Preserve the originating
destination when returning to the list.

## Checks

- A test renders the screen at its address (`memoryNavigation.go(...)` after building the agent
  cache) and covers opening, going back and the search.
- Look at it on a phone width: the toolbar wraps, rows truncate, nothing scrolls sideways.
