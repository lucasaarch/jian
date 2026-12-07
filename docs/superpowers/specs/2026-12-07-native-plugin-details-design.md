# Native plugin detail content

## Intent

Make native plugin pages useful beyond connection management by showing up to three example
requests and clear information about the integration, while making Jian's shared data notice
visible on every plugin page.

## Design

- Add reusable `PluginExamples` and `PluginInformation` components and render them on native plugin
  detail pages.
- `PluginExamples` uses one locally bundled Jian background image and a curated list of at most
  three prompts per plugin. Clicking a prompt opens a bot picker; choosing a bot opens its
  conversation with the prompt in the draft. It never sends the prompt automatically.
- `PluginInformation` reads Jian-owned metadata keyed by plugin ID: category, official website,
  privacy policy, and terms of service. Start with GitHub and Linear. Show factual tool counts and
  read/write capabilities from the plugin catalog; do not invent a version.
- Show one shared Jian privacy notice after the metadata. It explains that tool calls can send
  request information to the provider, provider policies apply, tools can read or change connected
  account data, and users can disconnect integrations in Customize → Plugins.
- Keep marketplace plugins and MCP servers out of this change.

## Approaches

- **Shared presentation and data keyed by plugin ID (chosen):** one image and reusable components,
  with examples and official links maintained by Jian. This keeps all native plugin pages aligned
  and lets the metadata remain explicit and reviewable.
- **Separate artwork and page implementation per plugin:** allows more variation, but duplicates
  layout and makes future native integrations harder to keep consistent.
- **Send an example immediately or use the currently selected bot:** either skips the bot choice or
  can execute a request before the user reviews it, so neither fits the requested flow.

## Constraints and non-goals

- Keep plugin metadata in the panel; the existing `PluginView` does not carry category or legal
  links, and no gateway protocol change is needed.
- Bundle the generated background locally so plugin pages do not depend on a remote image service.
- The page is informational; this change does not expand GitHub or Linear tool capabilities.
- Examples are curated UI content, not generated from plugin descriptions.

## Open implementation choices

- Use the existing bot list and navigation state to implement the picker and transfer the prompt
  into the selected bot's new conversation draft without sending it.
- Curate up to three prompts for each currently available native plugin.
- Use official provider URLs: GitHub (`github.com`, `github.com/site/privacy`, GitHub Terms of
  Service) and Linear (`linear.app`, `/privacy`, `/terms`).
