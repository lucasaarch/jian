# Plugins from Claude Code and Codex marketplaces

Status: design, 2026-12-06. Spans this repository (gateway, panel, protocol, a new shared crate)
and `jian-cloud` (the Cloud).

## Intent

Plugins becomes the one place where the owner gives the bots tools: Jian's native plugins
(GitHub, Linear), MCP servers, and plugins installed from the marketplaces of Claude Code and
Codex. The owner wants Jian to be compatible with those marketplaces, so the plugins people
already publish work in Jian without being rewritten.

Marketplaces and plugins live in GitHub repositories. Every read of GitHub goes through the Jian
Cloud using the signed-in user's Cloud session. Today this is available on the Cloud gateway;
supporting a self-hosted gateway connected to a Cloud account is future work.

## Goals

- MCP stops being a separate thing. Every MCP server is a plugin: one the owner adds by hand
  ("Add MCP server") is a plugin with one server.
- The owner adds a marketplace (a GitHub repository with a Claude Code or Codex marketplace file),
  browses its plugins, installs one, updates it and uninstalls it.
- An installed plugin gives the bots its **skills** and its **remote MCP servers** (streamable HTTP).
- Everything else a plugin carries is listed on its page as "Not supported in Jian".
- An installed plugin is on for every bot. The owner turns it off for a bot, or turns off single
  tools of it, in that bot's settings.
- Marketplace access is available only while the user is signed in to a Jian Cloud account. The
  Cloud gateway is supported today; using a Cloud account with a self-hosted gateway is future work.

## Non-goals (for now)

- Local MCP servers (`command`/`args`, stdio), also on connected machines. A later step may run
  them on a machine through the desktop app or `jian-remote`.
- Slash commands, subagents (`agents/`), hooks, LSP servers, output styles, themes, `bin/`,
  Codex apps (`.app.json`), `userConfig` channels, monitors, workflows.
- Plugin sources other than GitHub: `npm`, `archive`, `command`, and `url`/`git-subdir` sources that
  point outside github.com.
- Publishing plugins from Jian, or a Jian-format plugin.
- Automatic updates.

## Anti-goals

- The gateway never calls GitHub for plugins or marketplaces, directly or through `git`.
- The Cloud's `GITHUB_TOKEN` must not become a free GitHub proxy: only an authenticated Cloud
  account gets marketplace and plugin data, within size limits and a per-account rate. Private
  repositories are never returned, even when the Cloud token can read them.
- Nothing from a plugin runs code on the gateway or a machine: no hooks, no scripts, no stdio.
- No skill or server from a plugin reaches a bot the owner turned it off for.

## Decisions made with the owner

1. Compatibility scope is option A: skills and remote MCP servers work; the rest is shown as not
   supported. Local MCP servers on a connected machine are the likely next step.
2. Installed means on for every bot, and the owner switches it off per bot and per tool (option B).
   This becomes the rule for native plugins too, replacing "a plugin belongs to the workspace, so
   no agent switches it on or off" in `skills/builtin/about-jian.md`.
3. Skills of a plugin are the plugin's, not the owner's library: they do not count toward
   `MAX_LIBRARY_SKILLS` (60) and are not edited in the library.
4. The Cloud resolves marketplaces and plugins (approach A below).
5. The owner accepted these proposals as a whole ("toca fogo"):
   - The Plugins page has, at the right of its search field, a **+** menu: "Add marketplace" and
     "Add MCP server".
   - Native plugins show as the marketplace "Jian". Linear, hidden today because it has no connect
     fields, is listed too.
   - Two marketplaces come added: `anthropics/claude-plugins-official` and `openai/plugins`. The
     owner may remove them.
   - "Add MCP server" is today's MCP form; the server becomes a plugin. The MCP page leaves
     Settings, and a bot's MCP page becomes that bot's Plugins page.
   - An install is pinned to a commit. When the marketplace has a newer one, the plugin shows
     "Update". Nothing updates by itself.
   - A server that needs OAuth uses the existing MCP OAuth flow. One that needs a key or a header
     asks for it at install, and the value goes to the vault.
   - Marketplace reads require the caller’s active Jian Cloud session. The gateway sends that session directly to the Cloud. The Relay is not in this path; it handles OAuth and event delivery. A self-hosted gateway account cannot access Cloud marketplaces yet; "Add MCP server" still works.

## Approaches

- **A. The Cloud resolves everything (chosen).** The Cloud fetches the marketplace file, the
  plugin manifests and the skill files from GitHub, turns each plugin into a normalized Jian
  bundle (skills, remote servers, unsupported parts), caches it by commit and hands it to the
  gateway. The code that reads the formats is a crate of this repository that the Cloud depends
  on, as it already depends on `jian-store` and `jian-relay`. The gateway never sees GitHub, and a
  format change of Claude or Codex needs a Cloud deploy, not a gateway release.
- **B. The Cloud is a thin GitHub proxy; the gateway reads the formats.** A simpler Cloud, but
  every self-hosted gateway needs a release to follow a format change, and each gateway makes many
  more requests.
- **Dropped: the gateway reads GitHub itself**, as skill import does today with `git`. It is what
  the owner ruled out.

## How it fits what exists

- **Plugins are a Rust trait** (`crates/plugins/jian-plugin-api/src/plugin.rs`), compiled in and
  registered in `bins/jian-server/src/plugins.rs`. Accounts live in `connector_accounts` (scope
  `shared` or `agents`), secrets in the vault under `connector:<id>`, per-bot choices in
  `agent_connector_choices` (`enabled`, `tools`, NULL meaning every tool).
  `PluginRegistry::resolve` (`registry.rs`) is the one place that decides a bot's tools.
- **MCP is already a plugin** (`crates/plugins/jian-plugin-mcp`): each server is a
  `connector_accounts` row with `plugin = 'mcp'`. Streamable HTTP is always compiled in; stdio is
  only in the `self-hosted` build. OAuth (discovery, dynamic registration or a manual client id,
  refresh) is in `oauth.rs`. Its HTTP goes through the host's HTTP door, which refuses private
  addresses in the Cloud edition.
- **Skills**: the library (`skills`, `skill_versions`, `agent_skills`, `skills_off`), imported with
  `git` (`crates/jian-skills/src/git.rs`), limited to 60.
- **The Cloud** (`jian-cloud`, Laravel-for-Rust) has Redis (cache, locks), a queue and a scheduler,
  `Throttle` on routes, and a GitHub API client that reads public repository metadata and content
  with `GITHUB_TOKEN`. It already reads and writes `relay.keys` through `jian-relay`'s store, which
  has `verify_key` (`crates/jian-relay/src/store/keys.rs`). The Relay serves OAuth and event delivery;
  marketplace requests use the user's Cloud session directly.
  Marketplace endpoints require a valid Jian Cloud session. The Cloud uses its server-side GitHub token only to read public repositories; it checks repository visibility before returning cached or fresh marketplace and plugin content.

## The design

### Formats (new crate in this repository)

A crate, say `jian-plugin-formats`, with no IO: it takes file contents and returns typed values.
Both the Cloud and the gateway's tests use it.

- **Marketplace files**, looked up in this order: `.claude-plugin/marketplace.json`,
  `.agents/plugins/marketplace.json`. A repository with both is one marketplace; Claude's file wins
  on a conflict (it is the one Codex also reads as a fallback).
- **Plugin sources**: a relative path in the marketplace's repository (Claude's `"./…"`, Codex's
  `{source: "local", path}` or a plain path string), Claude's `{source: "github", repo, ref, sha}`,
  and `url` / `git-subdir` sources whose URL is on github.com. Any other source makes the entry
  listed as unavailable, with the reason, not an error for the whole marketplace (Codex skips such
  entries the same way).
- **Plugin manifests**: `.claude-plugin/plugin.json` (optional in Claude: without it the plugin's
  name is its directory's), `.codex-plugin/plugin.json`, or a portable root `plugin.json`
  (`agent-plugins.org` schema, OpenAI settings under `extensions["com.openai"]`). Display fields
  come from Claude's `displayName`/`description`/`author`/`homepage`/`icon` and Codex's `interface`
  (`displayName`, `shortDescription`, `longDescription`, `developerName`, `logo`, `brandColor`).
- **Skills**: `skills/<name>/SKILL.md` (both), a manifest's `skills` path, or a root `SKILL.md` when
  there is no `skills/`.
- **MCP servers**: Claude's `.mcp.json` or the manifest's `mcpServers` (inline map, or a `./…json`
  path); Codex's `.mcp.json` (legacy) or portable `mcp.json`. A server with `type` `http` or
  `streamable-http` and an https `url` is supported. `command` (stdio), `sse`, `ws`, `.mcpb`/`.dxt`
  bundles and non-https URLs are listed as not supported, with the reason.
- **What a server asks for**: `${VAR}` / `${VAR:-default}` and `${user_config.KEY}` in a URL or a
  header become fields the owner fills at install; `headersHelper` is not supported. Codex's
  `extensions["com.openai"].auth`: `none`; `api_key` with `headerScheme` (bearer, basic,
  custom_header) becomes one secret field; `oauth` maps to the existing OAuth flow (`dcr`, or
  `provided` with its client id; `cimd` is not supported yet); `mixed` offers both. Claude's
  `oauth_resource` and `${CLAUDE_PLUGIN_ROOT}`-style variables are kept or reported, never
  executed.
- **Not supported, listed by kind**: commands, agents, hooks, LSP servers, output styles, themes,
  `bin/`, monitors, workflows, Codex apps, dependencies. The list shows what the plugin would
  have done, so the owner knows what is missing.

### The Cloud

- `GITHUB_TOKEN` in a new config section; a GitHub client that sends it with `User-Agent` and
  `X-GitHub-Api-Version`, and uses `If-None-Match` so unchanged answers cost no rate.
- **Resolve a ref to a commit** for a marketplace (default branch unless the owner gave
  `owner/repo@ref`), then read the files at that commit. Everything is cached in Redis by
  `(repo, commit)`, which never changes, so the cache is safe to keep long; a ref's commit is
  cached for a short while (minutes) to bound the API calls while showing new versions soon.
  `cache::lock` prevents two fetches of the same thing at once.
- **Endpoints** (JSON, under `/api`), each requiring `Authorization: Bearer <Jian Cloud session>` authenticated against the Cloud database and throttled per Cloud account:
  - read a marketplace (`owner/repo[@ref]`): its name, commit, and plugin entries with display
    fields, source, and whether each is available;
  - read a plugin of a marketplace at a commit: the normalized bundle (skills with their files,
    supported servers with what they ask for, unsupported parts with reasons).
- **Limits**: a cap on files per plugin, on bytes per file (the skill import's 1 MiB) and per
  bundle, and on plugins per marketplace. Over a limit is an error with the reason, not a partial
  bundle.
- Tests are HTTP feature tests with GitHub faked, in `jian-cloud/tests`.

### The gateway

- **Reaching the Cloud**: a `JIAN_CLOUD_URL` (defaulting to the public Cloud) and the existing
  the caller’s active Jian Cloud session. Self-hosted owner tokens cannot access these endpoints; the Cloud session is validated even for gateway-local marketplace/install operations. The Relay is not part of this path; MCP servers added by hand still work.
- **Store** (new tenant migrations; published ones stay untouched):
  - marketplaces the owner added (repo, ref, name, last commit seen); the two defaults are added
    for every tenant;
  - installed plugins: `name@marketplace`, the commit, the bundle as installed, the time;
  - a plugin's skills, apart from the library, with their files;
  - a plugin's servers as `connector_accounts` rows of the `mcp` plugin, linked to their installed
    plugin, so `jian-plugin-mcp` runs them unchanged; their secrets in the vault as today.
- **Per bot** (owner decision 2): an installed plugin, and a native plugin's shared account, is on
  for every bot unless the bot has a choice saying otherwise. `agent_connector_choices` already
  holds this for servers and native plugins; plugin skills need the same "on unless turned off"
  choice per bot. `PluginRegistry::resolve` stays the one place for tools.
- **Install**: the gateway asks the Cloud for the bundle at the marketplace's commit, shows what it
  brings and asks for the fields its servers need, then stores it in one transaction. Uninstall
  removes its skills, its servers' accounts and their secrets. Update fetches the bundle at the
  new commit, shows what changed, keeps filled-in values that still apply and asks for new ones.
- **Runs** see a plugin's skills like library skills (the bot reads them when it needs them) and its
  servers' tools as today's MCP tools, named after the server's account.
- **Routes** follow `crates/AGENTS.md`: each new route is added to `ROUTES` and `ROUTE_TESTS` with
  a tenant isolation test (tenant A can read and change nothing of tenant B's marketplaces and
  installs, both ways).
- **Protocol**: new types in `crates/jian-protocol`, then `make protocol-gen`.

### The panel

- **Customize Sidebar**: Plugins and Skills as now; Installed lists installed plugins and connected
  native plugins.
- **Plugins page**: the search field with the **+** menu at its right ("Add marketplace", "Add MCP
  server"); Installed; then each marketplace's plugins, with the marketplace's own menu (refresh,
  remove). A plugin's page or dialog shows its description and author, what it brings (skills,
  servers), what is not supported and why, and Install / Update / Uninstall.
- **Add marketplace** takes `owner/repo`, `owner/repo@ref` or a github.com URL.
- **Add MCP server** is today's MCP form (`McpFlow`, `McpDialog`).
- **Settings** loses its MCP page. A bot's MCP page (`AgentMcpPage`) becomes the bot's Plugins
  page: each installed plugin and connected native plugin, on or off, and its tools.
- Stories for each new screen and state, played in WebKit.

### Built-in skill

`skills/builtin/about-jian.md` changes in the same work: what a plugin is now (native, from a
marketplace, or an MCP server added by hand), that it is on for every bot unless turned off in
the bot's settings, what of a Claude Code or Codex plugin works in Jian, and where it is all done.
The sentence that sets plugins apart from MCP servers goes.

## Skills written for another app (decided with the owner)

Skills from Claude Code and Codex plugins name those apps' tools (`Bash`, `Read`, `Edit`, `Task`,
`apply_patch`, …). The project's rule is that the agent is never told of a tool the run does not
have. The owner chose:

- **No alias tools.** Jian does not register tools under the other apps' names: duplicates would
  cost context and confuse the model.
- **A glossary instead.** When a run carries plugin skills, the bot is also told, once, which of
  its tools stand for the names those skills use, built at run time from the tools that run has.
  A tool the run lacks is left out of the glossary, so the rule holds. The starting table, from
  the tools in `crates/jian-runtime/src/tools`:

  | Claude Code | Codex | Jian |
  |---|---|---|
  | `Bash` | `shell` | `shell` |
  | `Read` | | `read_file` |
  | `Write` | | `write_file` |
  | `Edit`, `MultiEdit` | `apply_patch` | `edit_file`, `apply_patch` |
  | `Glob` | | `find_files` |
  | `Grep` | | `search_files` |
  | `LS` | | `list_directory` |
  | `Task`, `Agent` | | `spawn_subagent` |
  | `WebFetch`, `WebSearch` | | `browser_open`, `browser_read`, when the run has a machine with a browser |

  `TodoWrite` and Codex's `update_plan` have no counterpart: Jian's `use_tools` runs several calls at
  once and is not a to-do list, so naming it would mislead the bot. (Table corrected on 2026-12-06
  from the tools' real names; the first draft guessed `glob` and plan tools.)
- **The install view lists what has no counterpart** ("this skill names `NotebookEdit`, which Jian
  does not have"), and the owner decides whether to install. The skill is installed as written.

## Calls made after the builder check (not discussed with the owner; open to change)

1. **Scope.** "On for every bot unless turned off" applies to `shared` accounts and to installed
   plugins. An account the owner scoped to some bots (`agents`) keeps reaching only those bots;
   nothing is migrated wider. A plugin's servers are always `shared` accounts.
2. **Plugin skills in a run.** They are listed to the bot with the library's skills, named
   `<plugin>:<skill>` as Claude Code does, so they never clash with a library skill or another
   plugin's. The library-wide off switch (`skills_off`) is for library skills only. The per-bot
   choice is per skill, as it is per tool for servers, and turning a plugin off for a bot turns off
   all of its skills and servers.
3. **Rate and access.** The Cloud throttles by account and validates the session before any marketplace response, including cache hits. Before returning marketplace or plugin content, it confirms every source repository is public; private repositories are refused with a generic not-found response, even if the Cloud GitHub token can read them.
4. **What an install is pinned to.** The commit of the repository that holds the plugin's files
   (the marketplace's for a relative source, the plugin's own for a `github` source), plus a hash
   of the normalized bundle. "Update" shows when the bundle the marketplace points to now has a
   different hash, so a marketplace commit that does not change the plugin shows no update.
5. **Update keeps the owner's work.** Server accounts are updated in place, matched by server
   name, so per-bot and per-tool choices stay. Filled-in fields are kept when a field of the same
   name is still asked for. A server that is gone is removed with its secrets and choices; a tool
   that is gone loses its choice.
6. **Plugins with nothing Jian can use** (no skill and no supported server) are listed but cannot
   be installed; the page says why.
7. **Existing MCP servers** become hand-added MCP server plugins, in place, with no data moved.
   Adding a stdio server by hand stays in the self-hosted build, as today; the non-goal is about
   stdio servers that come from a plugin.
8. **The gateway re-validates every bundle** it gets from the Cloud: sizes, names, https only, and
   for servers that come from a plugin, public hosts only, in every edition. A hand-added server
   keeps today's rules. The install view shows each skill's text before the owner installs, since
   a skill is text the bot will follow.

## Left to the builder

- The crate's name and module layout; the table and column names; the exact endpoint paths.
- Cache lifetimes within "long for a commit, minutes for a ref", and the exact limits.
- How the Cloud's two default marketplaces reach existing tenants (a migration, or on first read).
- Whether the bundle is stored whole or split across tables, as long as an install can be shown
  exactly as it was installed.
- The order of the work, as long as each step ships with its tests.
