# Native Plugin Details Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add reusable example prompts and Jian-owned integration information to every native plugin detail page.

**Architecture:** Keep integration metadata and curated prompt examples in a frontend catalog keyed by plugin ID. Render them through reusable sections with one bundled Jian background image. Choosing an example opens a bot picker; selecting a bot opens its home conversation and fills the draft without sending it.

**Tech Stack:** React, TypeScript, Tailwind, TanStack Query, Zustand, Storybook.

**Spec:** `docs/superpowers/specs/2026-12-07-native-plugin-details-design.md`

## Global Constraints

- Product UI and copy remain in English.
- Do not change `PluginView` or the gateway protocol for metadata.
- Keep the generated illustration local to the app bundle.
- Display no more than three example prompts for any plugin.
- Choosing an example never sends it automatically.
- Do not add or run automated tests unless requested; run focused type and lint checks.

## Review Focus

- Missing metadata for a future native plugin: render its known tool details and the shared Jian notice without fabricated links or category.
- A plugin with no example prompts: omit the examples section cleanly.
- User cancels bot selection: keep them on the plugin page and do not change any draft.
- Bot home is not ready yet: wait for it before navigating and setting the draft.
- Prompt selection from an account without bots: show an empty bot-picker state; do not send or discard text silently.

---

### Task 1: Catalog and reusable plugin sections

**Files:**
- Create: `apps/jian/src/components/plugins/pluginDetails.ts`
- Create: `apps/jian/src/components/plugins/PluginExamples.tsx`
- Create: `apps/jian/src/components/plugins/PluginInformation.tsx`
- Modify: `apps/jian/src/components/plugins/PluginDetailPage.stories.tsx`
- Create: `apps/jian/src/assets/plugin-examples-background.jpg`
- Modify: `apps/jian/src/components/plugins/PluginDetailPage.tsx`

**Interfaces:**
- `pluginDetails[id]` provides `category`, `website`, `privacy`, `terms`, and up to three `examples`.
- `PluginExamples` accepts `examples: string[]` and `onChoose: (prompt: string) => void`.
- `PluginInformation` accepts `plugin: PluginView` and displays catalog metadata plus its shared Jian notice.

- [x] Generate a subtle, dark Jian-compatible abstract background, optimize it as a JPEG, and bundle it at the listed asset path.
- [x] Define GitHub and Linear categories and official website, privacy, and terms URLs; add at most three curated prompts for each.
- [x] Implement the reusable examples panel and the information section, including factual read/write and total tool counts from `plugin.tools`.
- [x] Render both sections after Applications on every native plugin detail page. Hide the examples panel when that plugin has no curated prompts.
- [x] Run Biome on the changed files and inspect the rendered GitHub and Linear pages in Storybook.

### Task 2: Bot picker and safe draft handoff

**Files:**
- Create: `apps/jian/src/components/plugins/PluginExampleBotDialog.tsx`
- Create: `apps/jian/src/components/plugins/PluginExampleBotDialog.stories.tsx`
- Modify: `apps/jian/src/components/plugins/PluginDetailPage.tsx`
- Modify: `apps/jian/src/components/plugins/PluginsPage.tsx`
- Modify: `apps/jian/src/components/AppShell.tsx`
- Use: `apps/jian/src/platform/threadsApi.ts` (`openHome`)
- Use: `apps/jian/src/stores/chatStore.ts` (`useChatStore.getState().setDraft`)

**Interfaces:**
- `PluginExampleBotDialog` receives `agents`, a pending `prompt`, `onChoose(agentId, prompt)`, and open state.
- `PluginsPage` forwards the selected `agentId` and prompt to `AppShell` through `onStartExample`.
- `AppShell` opens that agent's home using `openHome`, stores the text with `setDraft(home.id, prompt)`, then navigates to the agent home.

- [x] Add an accessible bot picker with agent names and a cancel action; opening it does not mutate chat state.
- [x] Wire example clicks through the plugin detail page and picker to the app shell.
- [x] On bot selection, open/reuse the home, save the prompt as its draft, and navigate to that bot. Never call `startRun` or post a message.
- [x] Add Storybook stories showing the picker and empty state; run Biome and TypeScript checks.

### Task 3: Focused verification

**Files:**
- Inspect: `apps/jian/src/components/plugins/PluginDetailPage.stories.tsx`

- [x] Confirm the Storybook page shows the shared generated panel, the maximum of three prompts, GitHub and Linear information, and the global notice.
- [x] Review the bot selection path: it opens/reuses the home, sets its draft, and navigates; it does not create a run or send a message. Automated and live send-flow testing was not run per repository instructions.
- [x] Run `pnpm --dir apps/jian exec tsc --noEmit`, focused Biome checks, and `git diff --check`.
