# Plugin Formats Crate Implementation Plan (1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A crate with no IO that reads Claude Code and Codex marketplace and plugin files and turns a plugin into a normalized Jian bundle: skills, supported remote MCP servers with what they ask for, and the parts Jian does not support.

**Architecture:** `crates/jian-plugin-formats`, pure functions over strings and an in-memory file tree. The Cloud (plan 2) fetches the files from GitHub and calls it; the gateway (plan 3) uses its types to store bundles and re-validates them with its `validate`. Every type that crosses the Cloud/gateway boundary derives `Serialize`/`Deserialize` with camelCase fields.

**Tech Stack:** Rust 2024, `serde`, `serde_json`, `sha2`, `thiserror`, `url` (all already in `[workspace.dependencies]`), nextest.

**Spec:** `docs/superpowers/specs/2026-12-06-plugin-marketplaces-design.md` (sections "Formats", "Skills written for another app", "Calls made after the builder check").

The four plans, in order: **1. this crate** → 2. the Cloud's GitHub client and endpoints (`jian-cloud`) → 3. the gateway: store, routes, install/update, per-bot choices, runs and glossary → 4. the panel and the built-in skill. Each is written once the one before it has landed, from what it actually produced.

## Global Constraints

- Follow `crates/CLAUDE.md`: crate opens with `//!` (role, what it does not do, who uses it); `///` on every `pub` item; one `thiserror` enum (`FormatError`), variants carry context; no `unwrap`/`expect`/`panic!` outside tests; modules near 400 lines, `foo.rs` beside `foo/`, never `mod.rs`; `[lints] workspace = true`; versions only in `[workspace.dependencies]`.
- No IO: no network, files, clock or environment. Input is `&str` and `FileTree`.
- English only. Test fixtures use fictional names (`acme-tools`, `northwind`), never real plugins.
- Only github.com sources are resolvable; every other source is an `Unavailable` entry with its reason, never an error for the whole marketplace.
- A supported server is `type` `http` or `streamable-http` with an `https` URL. Everything else a plugin carries is reported in `unsupported`, with a reason.
- Nothing from a plugin is executed or expanded: `${…}` placeholders are kept as written and reported as fields.
- Run checks with the toolchain pinned by `rust-toolchain.toml`: `cargo fmt --all --check`, `cargo clippy -p jian-plugin-formats --all-targets -- -D warnings`, `RUSTDOCFLAGS="-D warnings" cargo doc -p jian-plugin-formats --no-deps`, `cargo nextest run -p jian-plugin-formats`.
- Commits have no AI attribution lines.

## Review Focus

1. A marketplace file with one malformed entry: the other entries still parse; the bad one is `Unavailable` with the reason (test in Task 1).
2. A path in a manifest that climbs out of the plugin (`../x`, `/etc`, `./a/../../b`): refused as unsupported, never read (test in Task 2).
3. A plugin whose only server is stdio and that has no skills: the bundle has no skills and no servers, and `Bundle::installable()` is false (test in Task 3).
4. The same plugin files in a different order (map order, file order) give the same `hash` (test in Task 5).
5. A skill that mentions both a tool Jian has (`Bash`) and one it lacks (`NotebookEdit`): only `NotebookEdit` is in `without_counterpart` (test in Task 4).

---

### Task 1: Crate and marketplace files

**Files:**
- Create: `crates/jian-plugin-formats/Cargo.toml`, `crates/jian-plugin-formats/src/lib.rs`, `crates/jian-plugin-formats/src/error.rs`, `crates/jian-plugin-formats/src/marketplace.rs`
- Modify: `Cargo.toml` (root, `[workspace.dependencies]`: `jian-plugin-formats = { path = "crates/jian-plugin-formats" }`)
- Test: `crates/jian-plugin-formats/tests/marketplace.rs`

**Interfaces:**
- Produces:
  - `pub const MARKETPLACE_FILES: [&str; 2] = [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"];` (lookup order; Claude's wins on a conflict)
  - `pub fn parse_marketplace(claude: Option<&str>, codex: Option<&str>) -> Result<Marketplace, FormatError>` — `Err(FormatError::NoMarketplace)` when both are `None`; `Err(FormatError::Json { file, message })` when a present file is not JSON or has no `plugins` array.
  - `pub struct Marketplace { pub name: String, pub display_name: Option<String>, pub entries: Vec<Entry> }`
  - `pub struct Entry { pub name: String, pub description: Option<String>, pub category: Option<String>, pub source: EntrySource }`
  - `pub enum EntrySource { Relative { path: String }, Github { repo: String, path: Option<String>, reference: Option<String>, sha: Option<String> }, Unavailable { reason: String } }`
  - `pub enum FormatError` (in `error.rs`), starting with `NoMarketplace` and `Json { file: String, message: String }`.

- [ ] **Step 1: Write the failing tests** in `tests/marketplace.rs`:
  - `claude_marketplace_with_relative_and_github_sources`: `parse_marketplace(Some(r#"{"name":"acme","owner":{"name":"Acme"},"plugins":[{"name":"lint","source":"./plugins/lint","description":"Lints"},{"name":"deploy","source":{"source":"github","repo":"acme/deploy","ref":"v2"}}]}"#), None)` → name `"acme"`, entries `[lint: Relative{path:"plugins/lint"}, deploy: Github{repo:"acme/deploy", path:None, reference:Some("v2"), sha:None}]` (leading `./` dropped).
  - `codex_marketplace_with_local_and_git_subdir`: `{"name":"northwind","interface":{"displayName":"Northwind"},"plugins":[{"name":"docs","source":{"source":"local","path":"./plugins/docs"},"category":"Productivity"},{"name":"sheets","source":{"source":"git-subdir","url":"https://github.com/northwind/tools.git","path":"sheets","sha":"<40 hex>"}}]}` → `display_name` `"Northwind"`, `docs` Relative, `sheets` Github{repo:"northwind/tools", path:Some("sheets"), sha:Some(..)}.
  - `sources_outside_github_are_unavailable`: entries with `{"source":"npm",…}`, `{"source":"url","url":"https://gitlab.com/a/b.git"}`, `{"source":"command",…}` → each `Unavailable` with a reason naming the source kind; the marketplace still parses.
  - `one_malformed_entry_does_not_sink_the_rest` (Review Focus 1): an entry with no `source` → `Unavailable{reason}`; its neighbours parse.
  - `claude_file_wins_on_a_conflict`: both files name plugin `lint` with different sources → the Claude source; a plugin only in the Codex file is added.
  - `no_file_is_an_error` and `not_json_is_an_error` (`FormatError::Json` names the file).

- [ ] **Step 2: Run them to see them fail**

Run: `cargo nextest run -p jian-plugin-formats --test marketplace`
Expected: FAIL to compile (`parse_marketplace` not found).

- [ ] **Step 3: Implement** `Cargo.toml` (deps: `serde`, `serde_json`, `sha2`, `thiserror`, `url`), `lib.rs` (`//!` doc and re-exports), `error.rs`, and `marketplace.rs`. Parse into `serde_json::Value` first and map each entry on its own, so one bad entry becomes `Unavailable` instead of failing the file. A github `url` is `https://github.com/<owner>/<repo>(.git)?`; anything else is `Unavailable`.

- [ ] **Step 4: Run the tests and the crate checks** (Global Constraints). Expected: all pass, no warnings.

- [ ] **Step 5: Commit** — `git add Cargo.toml Cargo.lock crates/jian-plugin-formats && git commit -m "Read Claude Code and Codex marketplace files"`

### Task 2: Plugin manifests, skills and unsupported parts

**Files:**
- Create: `crates/jian-plugin-formats/src/tree.rs`, `src/bundle.rs`, `src/manifest.rs`, `src/skills.rs`
- Test: `crates/jian-plugin-formats/tests/plugin.rs`

**Interfaces:**
- Consumes: `FormatError` (Task 1).
- Produces:
  - `pub struct FileTree(BTreeMap<String, String>)` — text files keyed by path relative to the plugin's root, `/`-separated; `FileTree::new(files: impl IntoIterator<Item = (String, String)>) -> Self`, `fn get(&self, path: &str) -> Option<&str>`, `fn paths(&self) -> impl Iterator<Item = &str>`. The caller (the Cloud) puts in every text file under the plugin's root.
  - `pub fn read_plugin(entry_name: &str, tree: &FileTree) -> Result<Bundle, FormatError>`
  - `pub struct Bundle { pub name: String, pub display: Display, pub skills: Vec<Skill>, pub servers: Vec<Server>, pub unsupported: Vec<Unsupported>, pub hash: String }` (`servers` stays empty until Task 3, `hash` empty until Task 5)
  - `pub struct Display { pub display_name: Option<String>, pub description: Option<String>, pub author: Option<String>, pub homepage: Option<String>, pub version: Option<String> }`
  - `pub struct Skill { pub name: String, pub files: BTreeMap<String, String>, pub mentions: Vec<String>, pub without_counterpart: Vec<String> }` — `files` holds `SKILL.md` and the skill directory's other text files, paths relative to the skill directory; `mentions`/`without_counterpart` are filled in Task 4.
  - `pub struct Unsupported { pub kind: UnsupportedKind, pub name: String, pub reason: String }`
  - `pub enum UnsupportedKind { Command, Agent, Hook, Lsp, OutputStyle, Theme, Bin, Monitor, Workflow, App, Dependency, Server, Path }`
  - `impl Bundle { pub fn installable(&self) -> bool }` — true when there is at least one skill or one server.

- [ ] **Step 1: Write the failing tests** in `tests/plugin.rs`, each building a `FileTree`:
  - `claude_plugin_with_manifest_and_skills`: `.claude-plugin/plugin.json` `{"name":"lint","displayName":"Acme Lint","description":"…","version":"1.2.0","author":{"name":"Acme"}}`, `skills/check/SKILL.md`, `skills/check/reference.md` → one skill `check` with both files; display fields set.
  - `claude_plugin_without_manifest_takes_the_entry_name`: no `plugin.json`, `skills/a/SKILL.md` → `name == "lint"` (the entry's).
  - `root_skill_md_is_one_skill`: only `SKILL.md` at the root and no `skills/` → one skill named after the plugin.
  - `codex_plugin_display_from_interface`: `.codex-plugin/plugin.json` `{"name":"docs","skills":"./skills/","interface":{"displayName":"Docs","shortDescription":"…","developerName":"Northwind"}}` → display from `interface`, author `"Northwind"`.
  - `portable_root_manifest`: root `plugin.json` with `extensions["com.openai"].interface` → same mapping.
  - `unsupported_parts_are_listed`: files under `commands/`, `agents/`, `hooks/hooks.json`, `.lsp.json`, `bin/`, `.app.json`, and `"dependencies"` in the manifest → one `Unsupported` per part, each `kind` right and `reason` non-empty; skills still read.
  - `paths_that_leave_the_plugin_are_refused` (Review Focus 2): manifest `"skills": "../other"`, `"/etc"`, `"./a/../../b"` → `Unsupported{kind: Path}` each, nothing read from outside.

- [ ] **Step 2: Run them to see them fail** — `cargo nextest run -p jian-plugin-formats --test plugin`; expected: compile failure.

- [ ] **Step 3: Implement** the four modules. Manifest lookup order: `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `plugin.json`; unknown keys are ignored. A manifest path is accepted only if, after removing `./` and resolving `..` lexically, it stays inside the tree.

- [ ] **Step 4: Run the tests and the crate checks.** Expected: pass.

- [ ] **Step 5: Commit** — `git commit -m "Read plugin manifests and skills into a bundle"` (add the touched files).

### Task 3: MCP servers and what they ask for

**Files:**
- Create: `crates/jian-plugin-formats/src/servers.rs`, `src/fields.rs`
- Modify: `src/bundle.rs` (fill `servers` and server `unsupported` entries)
- Test: `crates/jian-plugin-formats/tests/servers.rs`

**Interfaces:**
- Consumes: `FileTree`, `Bundle`, `Unsupported` (Task 2).
- Produces:
  - `pub struct Server { pub name: String, pub url: String, pub headers: Vec<Header>, pub auth: ServerAuth, pub fields: Vec<Field> }` — `url` and header values keep their `${…}` placeholders.
  - `pub struct Header { pub name: String, pub value: String }`
  - `pub enum ServerAuth { None, ApiKey { scheme: KeyScheme, header: Option<String> }, OAuth { client: OAuthClient }, Mixed { scheme: KeyScheme, header: Option<String>, client: OAuthClient } }`
  - `pub enum KeyScheme { Bearer, Basic, CustomHeader }`, `pub enum OAuthClient { Dynamic, Provided { client_id: String } }`
  - `pub struct Field { pub key: String, pub label: String, pub secret: bool, pub default: Option<String> }`

- [ ] **Step 1: Write the failing tests** in `tests/servers.rs`:
  - `claude_mcp_json_http_server`: `.mcp.json` `{"mcpServers":{"acme":{"type":"http","url":"https://mcp.acme.test/mcp","headers":{"Authorization":"Bearer ${ACME_TOKEN}"}}}}` → one server, header kept as written, `fields == [Field{key:"ACME_TOKEN", label:"ACME_TOKEN", secret:true, default:None}]`.
  - `default_values_and_user_config`: url `https://${HOST:-mcp.acme.test}/mcp?team=${user_config.team}` → fields `HOST` (secret false, default `mcp.acme.test`) and `user_config.team` (label `team`, secret false). A field is secret when it appears in a header value or its name contains `TOKEN`, `KEY`, `SECRET` or `PASSWORD`.
  - `manifest_inline_and_path_servers`: `plugin.json` `"mcpServers": {"a": {...}}` and `"mcpServers": "./servers.json"` both read.
  - `codex_portable_auth`: `mcp.json` with `extensions["com.openai"].auth` of `{"type":"api_key","headerScheme":"custom_header","headerName":"X-Api-Key"}` → `ApiKey{scheme: CustomHeader, header: Some("X-Api-Key")}` and one secret field; `{"type":"oauth","client":{"mode":"dcr"}}` → `OAuth{client: Dynamic}`; `{"type":"oauth","client":{"mode":"provided","clientId":"abc"}}` → `Provided`; `"mode":"cimd"` → the server is `Unsupported{kind: Server}` with reason naming CIMD. `{"type":"mixed","headerScheme":"bearer","client":{"mode":"dcr"}}` → `Mixed{scheme: Bearer, header: None, client: Dynamic}` with one secret field.
  - `unsupported_servers`: `command` (stdio), `type: "sse"`, `type: "ws"`, a `url` without `type`, an `http://` URL, a `.mcpb` path, `headersHelper` → each `Unsupported{kind: Server, name}` with a reason; supported neighbours kept.
  - `stdio_only_plugin_is_not_installable` (Review Focus 3): only a stdio server, no skills → `servers` empty, `installable() == false`.

- [ ] **Step 2: Run them to see them fail.**

- [ ] **Step 3: Implement** `servers.rs` (lookup: manifest `mcpServers`, then `.mcp.json`, then `mcp.json`; server names unique, a later duplicate is `Unsupported`) and `fields.rs` (placeholder scan of `${NAME}`, `${NAME:-default}`, `${user_config.KEY}`; a field appears once even if used twice).

- [ ] **Step 4: Run the tests and the crate checks.**

- [ ] **Step 5: Commit** — `git commit -m "Read a plugin's remote MCP servers and their fields"`.

### Task 4: Tool names written for other apps

**Files:**
- Create: `crates/jian-plugin-formats/src/counterparts.rs`
- Modify: `src/skills.rs` (fill `mentions` and `without_counterpart`)
- Test: `crates/jian-plugin-formats/tests/counterparts.rs`

**Interfaces:**
- Produces:
  - `pub struct Counterpart { pub foreign: &'static str, pub jian: &'static [&'static str] }`
  - `pub const COUNTERPARTS: &[Counterpart]` — the spec's table, exactly: `Bash`→`shell`; `Read`→`read_file`; `Write`→`write_file`; `Edit`,`MultiEdit`→`edit_file`,`apply_patch`; `Glob`→`glob`; `Task`,`Agent`→`spawn_subagent`; `apply_patch`→`apply_patch`; `shell`→`shell`; `TodoWrite`,`update_plan`→ the plan tools; `WebFetch`,`WebSearch`→ the browser tools; `Grep`→ `shell` (with `rg`). Plan and browser tool names: read them from `crates/jian-runtime/src/tools/plan_tools.rs` and `crates/jian-server/src/machines/browser_tools.rs` and list them.
  - `pub const FOREIGN_TOOLS: &[&str]` — every known foreign name, those with a counterpart and those without (`NotebookEdit`, `NotebookRead`, `BashOutput`, `KillShell`, `SlashCommand`, `ExitPlanMode`, `LS`).
  - `pub fn mentions(skill_text: &str) -> Vec<String>` — foreign names that appear in the text as a whole word inside backticks or in the frontmatter's `allowed-tools`, sorted, unique.
  - The plan-3 glossary is built from `COUNTERPARTS` filtered by the run's tools; this crate does not know the run.

- [ ] **Step 1: Write the failing tests:**
  - `finds_backticked_and_allowed_tools`: text with ``Use `Bash` to run`` and frontmatter `allowed-tools: Read, Grep` → `["Bash","Grep","Read"]`.
  - `ignores_plain_words`: "Read the file and write it down" (no backticks, no frontmatter) → `[]`.
  - `without_counterpart_only_lists_what_jian_lacks` (Review Focus 5): skill with `` `Bash` `` and `` `NotebookEdit` `` → `mentions == ["Bash","NotebookEdit"]`, `without_counterpart == ["NotebookEdit"]`.
  - `every_counterpart_name_is_a_foreign_tool`: each `COUNTERPARTS[i].foreign` is in `FOREIGN_TOOLS`.

- [ ] **Step 2: Run them to see them fail.** **Step 3: Implement.** **Step 4: Run tests and crate checks.**

- [ ] **Step 5: Commit** — `git commit -m "Name the tools other apps' skills mention and Jian's counterparts"`.

### Task 5: Limits, validation and the bundle's hash

**Files:**
- Create: `crates/jian-plugin-formats/src/limits.rs`
- Modify: `src/bundle.rs` (`hash`), `src/error.rs` (new variants)
- Test: `crates/jian-plugin-formats/tests/limits.rs`

**Interfaces:**
- Produces:
  - `pub struct Limits { pub file_bytes: usize, pub bundle_bytes: usize, pub files: usize, pub entries: usize }` with `pub const DEFAULT: Limits = Limits { file_bytes: 1 << 20, bundle_bytes: 8 << 20, files: 200, entries: 500 };` (`file_bytes` is the skill import's 1 MiB; the others are the builder's call from the spec, written here once).
  - `pub fn validate(bundle: &Bundle, limits: &Limits) -> Result<(), FormatError>` — checks sizes and counts, skill names (`[a-z0-9][a-z0-9-]*`, at most 64 chars), every server URL `https`, and that `hash` matches the content. The Cloud runs it before serving; the gateway runs it again on receipt (spec call 8).
  - `pub fn check_marketplace(marketplace: &Marketplace, limits: &Limits) -> Result<(), FormatError>` — entry count.
  - `impl Bundle { pub fn compute_hash(&self) -> String }` — lowercase hex SHA-256 of the canonical JSON of the bundle without `hash` (`BTreeMap`s and sorted `Vec`s, so the order of the input never changes it). `read_plugin` sets `hash` with it.
  - New `FormatError` variants: `TooLarge { what: String, limit: usize }`, `BadName { name: String }`, `NotHttps { server: String }`, `HashMismatch`.

- [ ] **Step 1: Write the failing tests:**
  - `same_files_any_order_same_hash` (Review Focus 4): two `FileTree`s with the same files inserted in different orders, and an `.mcp.json` with the same servers in different key order → equal `hash`.
  - `a_changed_skill_changes_the_hash`.
  - `validate_refuses_each_limit`: a file over `file_bytes`, a bundle over `bundle_bytes`, more than `files` files, a skill named `Bad Name`, a server `http://` URL (built by hand, since `read_plugin` never yields one), a tampered `hash` → the matching `FormatError` each.
  - `serde_round_trip`: a bundle serialized to JSON and back is equal and still validates (the Cloud/gateway wire).
  - `check_marketplace_refuses_too_many_entries`.

- [ ] **Step 2: Run them to see them fail.** **Step 3: Implement.** **Step 4: Run the tests and all crate checks** (fmt, clippy, doc, nextest — Global Constraints). Expected: all green.

- [ ] **Step 5: Commit and push** — `git commit -m "Bound and hash plugin bundles"`, then `git push origin core-rust` (the owner's standing rule for finished work on `core-rust`). A release tag for the Cloud to depend on is the owner's decision, asked for at the start of plan 2.
