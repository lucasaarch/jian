---
name: jian-frontend
description: Build or refactor reusable Jian Desktop components and screens using existing renderer patterns. Use for page layouts, catalogs, agent settings, dialogs, toolbars, and related visual fixes in apps/jian.
---

# Jian frontend

## Find the reference before editing

Search `apps/jian/src/renderer` for the nearest shipped screen with the same purpose. Read its implementation, the components it composes, and any relevant stories. Check `components/ui` for the primitives it uses. For a new route, follow the corresponding case in `components/workspace/WorkspaceContent.tsx` to see how the existing screen enters the workspace.

Use the same page structure and components for equivalent interactions. Match the reference's heading and action placement, toolbar and filters, content width, row density, spacing, and empty and error states. Reuse its semantic tokens from `styles.css`. Keep the same visual pattern when only the data source, owner, or permissions change.

When there is no close precedent, or the plausible references imply visibly different layouts, ask which direction the user wants before implementing that part. Name the concrete choices and the trade-off. Follow explicit visual direction when the user has already given it.

## Design for reuse

Before adding or rewriting a component, check existing primitives and callers for the same interaction. Reuse or extend a shared component when its behavior applies to more than one feature. Keep its props focused on what changes between callers, such as content, labels, selection, actions, and busy or error states. Let the feature own its data, permissions, mutations, and navigation.

- Use `Overlay` and `OverlayActions` from `components/ui/Overlay.tsx` for shared modal structure and actions. Use `components/ui/DeleteConfirmationDialog.tsx` when a destructive action calls for typed-name confirmation. Agents, skills, schedules, and plugins already share that dialog and supply their own confirmation callback and copy. If a recurring confirmation needs a different interaction, give that interaction a reusable component and preserve the existing confirmation behavior where it is required.
- Keep a shared component's interface about the interaction it represents. Share the dialog shell, fields, and action behavior across features. Keep a feature's orchestration close to the screen, and justify each shared variant by a concrete difference in behavior or layout.
- Separate complex logic where it improves the reading flow. Put React state, effects, or subscriptions with a distinct lifecycle in a hook. Put query definitions and cache updates in `queries`, gateway calls in `api`, and reusable pure transformations in `lib` or a nearby feature helper. Split markup into smaller components when a section has a clear responsibility or reuse case. Keep simple event handlers and local UI state near the controls that own them.

See [Jian code readability](../jian-code-readability/SKILL.md) for choosing extraction boundaries and keeping helpers easy to follow.

## Use the catalog pattern for skills

For a skills page, start with **Customize → Skills** in `components/customize/SkillsPage.tsx`. **Customize → Plugins** in `components/customize/OfficialPlugins.tsx` is the companion reference for the shared catalog. Inspect `PluginCatalogToolbar.tsx`, `CatalogGrid.tsx`, and `PluginCatalogRow.tsx` in the same directory as needed.

- Use `components/ui/Page.tsx` for the heading, content width, scrolling, and toolbar. Follow the chosen catalog's placement and sizing for search, filters, and actions. Use the catalog grid and row presentation for skill groups.
- Apply that same layout to **Agent → Skills** in `components/settings/AgentSkillsPage.tsx`. The workspace catalog is the visual reference. Preserve the agent-scoped query, enable switches for workspace skills, read-only built-ins, and the path to Manage skills.
- Reuse the catalog row where the whole row opens a detail view. If a row needs an independent switch or menu, use a shared row variant or extract the common presentation so the controls can be siblings. Keep the visual alignment and separate keyboard targets. Check loading, errors, empty states, and pagination against the reference.

## Check the result against the reference

Open both surfaces at comparable content widths. Compare header and toolbar alignment, row sizing, wrapping, and interaction states. Check light and dark themes when the change affects surfaces or contrast. Use the component’s Story or an isolated local app. Use a rendered comparison to verify visual consistency and report any visual checks you could not perform.

Create a Storybook Story for each new component and update the relevant Stories when changing existing components. Add automated tests only for behavior. Follow [Jian testing](../jian-testing/SKILL.md) for Story structure, assertions, and verification commands.
