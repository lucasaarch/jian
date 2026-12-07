# Plugin Marketplaces Panel Implementation Plan

> **For agentic workers:** Implement this plan in the current `core-rust` workspace with
> superpowers:executing-plans. Preserve existing uncommitted changes and do not commit or push.

**Goal:** Let an owner browse Claude Code and Codex marketplaces, inspect and install compatible
plugins, update or remove installs, and control plugin skills for each bot.

**Architecture:** Use the existing gateway marketplace routes and generated protocol types through
`apps/jian/src/platform`; keep server state in React Query hooks; compose marketplace panels from
small dialogs and rows that follow current Plugins and Settings patterns. MCP servers added by
hand continue through `McpFlow`; marketplace plugins use the install routes, and their OAuth
servers use the existing MCP sign-in flow.

**Tech Stack:** React, TypeScript, TanStack Query, Base UI dialogs, Storybook stories in WebKit,
Biome.

**Spec:** `docs/superpowers/specs/2026-12-06-plugin-marketplaces-design.md`

## Global Constraints

- Only GitHub repositories are marketplace sources; the gateway reads them through the Jian Cloud.
- A marketplace plugin provides skills and remote MCP servers only; unsupported parts are listed
  with their reasons.
- A plugin install is pinned to the bundle hash shown in its preview. A stale hash is refused.
- Secrets are entered once, sent to the gateway, and never returned by an API.
- Installed plugins are on for every bot unless switched off for that bot; plugin skills have their
  own per-bot switch.
- Text shown by Jian stays in English. Stories use fictional names and synthetic values.
- Do not commit or push; the repository instructions reserve both for an explicit request.

## Review Focus

- A gateway without a connected Jian Cloud account still offers Add MCP server and explains why
  marketplace reads are unavailable.
- A marketplace refresh that fails keeps its last good entries visible with a retry action.
- A marketplace changes between preview and install; the stale preview is refused and the owner
  can reload it without losing entered secrets.
- API keys remain masked and are never rendered from a later marketplace or install response.
- OAuth and mixed-auth servers can finish sign-in after install without exposing their account
  tokens or the OAuth verifier.

### Task 1: Marketplace API and query state

**Files:**
- Create: `apps/jian/src/platform/marketplacesApi.ts`
- Create: `apps/jian/src/hooks/useMarketplaces.ts`
- Modify: `apps/jian/src/hooks/threadKeys.ts`
- Modify: `apps/jian/.storybook/preview.ts` (register the platform API mock)
- Tests/stories: new Storybook coverage in the consuming screen tasks

**Interfaces:**
- Consumes generated types re-exported by `@jian/protocol`: `MarketplacesList`, `MarketplaceView`,
  `PluginPreview`, `InstallPluginRequest`, `InstalledPluginsList`, `InstalledPluginDetail`,
  `PluginUpdatePreview`, `AgentPluginSkillsList`, `SetPluginSkillRequest`.
- Produces typed functions for list/add/remove/refresh marketplace, preview/install plugin,
  list/get/uninstall/update installed plugin, and list/set agent plugin skills. All path segments
  are encoded with `encodeURIComponent`; request errors preserve `GatewayError.status` and message.
- Produces hooks that invalidate only the affected marketplace, install, MCP account, or agent
  plugin-skill queries after mutations.

- [ ] Add the API module and query keys; verify TypeScript rejects mismatched request and response
  types with `pnpm exec tsc --noEmit` from `apps/jian`.
- [ ] Add the query and mutation hooks; keep a stale-preview `409` available to the dialog so it
  can refresh the preview and preserve form state.
- [ ] Run `pnpm exec biome check` on the two new files and `pnpm exec tsc --noEmit` from
  `apps/jian`.

### Task 2: Marketplace list and management

**Files:**
- Create: `apps/jian/src/components/plugins/AddMarketplaceDialog.tsx`
- Create: `apps/jian/src/components/plugins/MarketplaceSection.tsx`
- Modify: `apps/jian/src/components/plugins/PluginsPage.tsx`
- Modify: `apps/jian/src/components/plugins/PluginsPage.stories.tsx`

**Interfaces:**
- Consumes `useMarketplaces(gatewayUrl)` and the existing `McpFlow`.
- The `+` menu offers `Add marketplace` and `Add MCP server`.
- Marketplace sections show display name/repository, plugin entries, unavailable reasons, refresh,
  and remove actions. A refresh error leaves the last successful entries visible.
- Add accepts `owner/repo`, `owner/repo@ref`, or a GitHub repository URL; validation and final
  normalization remain on the gateway.

- [ ] Add stories for the two default marketplaces, an added marketplace, no Cloud account, load failure,
  add validation/error, refresh failure preserving entries, and remove confirmation.
- [ ] Run each new `PluginsPage` story in WebKit and confirm its observable result; do not infer
  success from `storyFinished` alone.
- [ ] Implement the menu, form, sections and states without changing hand-added MCP behavior.
- [ ] Run the stories again, `pnpm exec biome check` on changed files and `pnpm exec tsc --noEmit`.

### Task 3: Plugin preview and lifecycle

**Files:**
- Create: `apps/jian/src/components/plugins/MarketplacePluginDialog.tsx`
- Create: `apps/jian/src/components/plugins/PluginBundleDetails.tsx`
- Modify: `apps/jian/src/components/plugins/PluginsPage.tsx`
- Modify: `apps/jian/src/components/plugins/PluginsPage.stories.tsx`
- Modify: `apps/jian/src/components/settings/McpFlow.tsx` only if a narrow sign-in action is needed
  for an installed plugin's OAuth server.

**Interfaces:**
- Consumes `PluginPreview`, `PluginBundleView`, `InstalledPluginDetail`, `PluginUpdatePreview`, and
  `InstalledServerView` from `@jian/protocol` through Task 1 hooks.
- Preview renders description, author, version, skill text, remote servers and their auth/fields,
  unsupported items with reasons, and skills' foreign tool names without counterparts.
- Install/update send `expectedHash`, auth choices for mixed auth, and values keyed by server then
  field. API key inputs are password fields. Update shows added/removed/changed skills and servers,
  keeps same-named secrets by leaving unchanged answers out, and asks only `fieldsAsked`.
- Installed plugins can be updated, uninstalled after confirmation, or refreshed when their
  marketplace changes. OAuth servers offer Sign in through the MCP connect flow.

- [ ] Add stories for installable and non-installable plugins, unsupported content, empty required
  values, secret masking, mixed auth, stale hash, update diff, retained values, OAuth sign-in and
  uninstall confirmation.
- [ ] Run the new stories in WebKit before implementation and confirm the expected missing behavior.
- [ ] Implement the detail and lifecycle dialogs; keep server and skill displays small and reusable.
- [ ] Re-run those stories, `pnpm exec biome check` on changed files and `pnpm exec tsc --noEmit`.

### Task 4: Installed plugin navigation and bot skill choices

**Files:**
- Modify: `apps/jian/src/components/sidebar/CustomizeNav.tsx`
- Modify: `apps/jian/src/components/sidebar/CustomizeNav.stories.tsx`
- Modify: `apps/jian/src/components/settings/AgentPluginsPage.tsx`
- Modify: `apps/jian/src/components/settings/AgentPluginsPage.stories.tsx`
- Modify: `apps/jian/src/hooks/useMarketplaces.ts`
- Modify: `skills/builtin/about-jian.md` only if the existing entry does not accurately describe
  marketplace installs and per-bot skills.

**Interfaces:**
- Consumes the installed-plugin query and agent plugin-skills list/set hooks from Task 1.
- Customize's Installed group includes installed marketplace plugins and connected native plugins;
  update availability is visible and opens the install's update view.
- Each bot's Plugins page shows the plugin skills as `<plugin>:<skill>`, on unless turned off, with
  the existing skill-row switch pattern. Turning off a marketplace plugin still turns off all of
  its skills and servers through the existing agent connector choice.

- [ ] Add stories for installed plugins in Customize, update availability, no installs, a bot with
  multiple skills enabled, toggling one skill off/on, and plugin-off overriding skill toggles.
- [ ] Implement the list and per-bot controls using the established row patterns.
- [ ] Run the stories in WebKit, then run Biome and TypeScript checks on the full changed panel.

### Task 5: Final feature review

- [ ] Compare the finished panel with the spec's panel section and all five Review Focus cases.
- [ ] Run `make protocol-check` only if protocol sources change; otherwise rely on the already
  generated marketplace types.
- [ ] Run the relevant frontend build/typecheck, Biome and story suites; report any screen states
  that were not visually exercised.
- [ ] Review the complete branch diff, confirm no generated files were hand-edited, and leave all
  work uncommitted and unpushed.
