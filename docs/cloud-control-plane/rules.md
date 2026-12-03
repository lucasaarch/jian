# Regras de trabalho (vinculantes)

## Global Constraints

- Capabilities common to both editions are not Cargo features; only `self-hosted` and `cloud` are.
- Rust 1.99.1 is pinned. Rules in `AGENTS.md`, `crates/AGENTS.md`, `crates/CLAUDE.md`: modules near 400 lines; `foo.rs` beside `foo/`, never `mod.rs`; `///` on every `pub` item; no `unwrap`/`expect`/`panic!` outside tests; one `thiserror` enum per crate; `anyhow` only in `bins/`; libraries never read the environment; secrets only through the vault and `jian_store::secrets::Secret`, never logged.
- **Standard gate** (every task ends with it, on the crates the task touched, plus the workspace check):
  - `cargo nextest run --locked -p <crates>` (the default profile: it leaves out the slow tests listed in `.config/nextest.toml`; a task that wrote or changed one of them runs it with `--profile ci`)
  - `cargo clippy -p <crates> --all-targets --locked -- -D warnings` for the default build and with `--no-default-features --features cloud` (the desktop app no longer embeds a gateway, so there is no `local` edition)
  - `cargo fmt --all --check`
  - `cargo check --workspace --all-targets --locked`
  - `make protocol-check` when `crates/jian-protocol` changed (it regenerates `packages/protocol` with `cargo test -p jian-protocol --features ts-export`, fails on any diff or untracked file, then runs `tsc`).
- **Full suite** (once per wave after it merges, and the final review, LUC-141): `make rust-check-full`, or `cargo nextest run --workspace --locked --profile ci` for the tests alone. The `ci` profile runs every test, the slow ones too, as CI does.
- Commits are conventional (`refactor(server): …`, `feat(relay): …`), one per task, with NO AI attribution (no `Co-Authored-By`, no "Generated with"). Published migrations are immutable; fix forward.
- Migrations: tenant migrations take "next free number" after the highest file in `crates/jian-store/migrations/tenant/` once C3 has landed (0045 today, plus C3's); platform migrations for anything new start at 0015. Name files descriptively. The relay's own tables live in `crates/jian-relay/migrations/` (own schema `relay`, own control table), numbered from 0001.
- Wire values (verbatim from the spec): env `JIAN_RELAY_URL`, `JIAN_RELAY_KEY`; routes `POST /v1/plugins/{plugin}/connect` and `…/connect/finish` (owner-only); relay `POST /v1/connect/{provider}/start|exchange|unbind`, `POST /v1/token/{provider}/refresh`, `POST /v1/token/github/installation`, `GET /v1/link` (WebSocket), `/v1/phone/{route}`; pending connect TTL 10 minutes; relay code kept at most 2 minutes under a one-time `handle`; event ack by relay event id; unacked rows return to the queue after 60 s and are kept 24 h; pairing secret valid 5 minutes; Noise `Noise_IK_25519_ChaChaPoly_BLAKE2s` for sessions, `XX` for pairing.
- Two integrations, two ids: the Slack **channel** is `slack` under channels; the future Slack **plugin** is `slack` under plugins. Registries must keep them in separate namespaces; never share an id table.
- Guards that must not weaken: `ROUTES` and `ROUTE_TESTS` (`crates/jian-server/src/lib.rs`, `tests/gateway/isolation.rs`), `JOB_KINDS` (`crates/jian-testkit/src/coverage.rs`), `TwoTenants`, exhaustive protocol matches. Every new route gets a `ROUTES` line and a `ROUTE_TESTS` entry; every new job kind a `JOB_KINDS` entry.
- A private key or client secret never exists in a gateway. The relay stores no tokens, only bindings.

## Review Focus

Failure modes the spec implies that no phase's happy path covers, most likely first. Each has its test in the owning task.

1. A `return_to` outside the gateway's `public_url`/panel origin, a replayed or expired `handle`, and a `finish` for an `account_ref` that is expired or already used: refused, no account created (G1.2, G4.2).
2. Relay unconfigured or unreachable at boot and mid-run: the gateway boots, relay-mode connectors answer "relay not configured" and stay inert, the link reconnects with backoff (G3.3).
3. The gateway crashes between queueing the job and acking: the redelivered event queues nothing new (G3.3, G4.5).
4. One external id bound by two tenants: each gets its own copy and its own idempotency key; unbinding one leaves the other (G4.2, G4.4).
5. Oversized, malformed or unknown frames on `/v1/link` and `/v1/phone/{route}`, and a phone whose key was revoked: closed with a reason, nothing delivered (G4.5, G5.2, G5.5).

---


## Owner rule (2026-12-02): no provider leaks — binding on every task and every review
- Generic crates (jian-plugin-api, jian-channel-api, jian-server, jian-store, jian-runtime, jian-protocol + packages/protocol, jian-core, jian-testkit, jian-exec, jian-skills, jian-remote, jian-import) never name an integration provider (GitHub, Linear, Slack, Telegram, WhatsApp, Discord, …) nor model a provider concept (pull request, repo, issue, commit, branch, installation, team key, owner/repo) — in code, types, tables, routes, docs, tests or examples. Provider code lives in its plugin/channel crate; `bins/jian-server` may name them only to wire them. Model providers belong in jian-llm.
- Every implementer runs a provider-vocabulary grep over the generic crates it touched and pastes the output; every reviewer checks it and treats a new leak as Important.

---

## Owner change (2026-12-02, during G1.5): item actions instead of reviews

Plugins expose **item actions**, buttons that send something to an agent. This replaces a review-specific hook.

- **API.** `Plugin::actions() -> Vec<ActionDef { id, label, item_kinds, needs_agent }>` and `Plugin::run_action(ctx, ActionRequest { action, item: ItemRef, agent: Option<AgentId>, params }) -> ActionOutcome { sent }`.
- **Routes.** `GET /v1/plugins/{plugin}/actions` and `POST /v1/plugins/{plugin}/actions/{action}` (owner-only) replace `/v1/plugins/{plugin}/reviews`.
- **How an action runs.** It emits an `AgentEvent` with `agent` and `item` set. Its brief is written by the plugin and never contains text the item's author wrote. It is once per version where that matters, through `claim_once`.
- **Actions per plugin.**
  - **GitHub (G1.5):** `review`.
  - **Linear (G1.6):** `start` sends the issue to the chosen agent to begin work.
  - **Later:** GitHub `resolve_conflicts` and `update_branch`.
- **Events and polling.** Provider events such as CI status keep arriving through `handle`, which emits item events to linked threads or agents. Polling is a possible later plugin capability; it is not part of this plan.

## Owner change (2026-12-02, during G1.5): the plugin API is 100% generic

- **No provider vocabulary in `jian-plugin-api`.** No provider names (GitHub, Linear, Slack, X) and no provider concepts (pull request, repo, issue, commit, branch, `owner/repo`) in code, docs, tests or examples. Gate: `rg -in "github|linear|slack|pull|repo|issue|commit|branch|owner/" crates/plugins/jian-plugin-api` finds nothing.
- **Item identity is opaque.** `ItemRef { kind: String, id: String }`. The plugin defines and parses `id`. `scope`, `number` and `ItemRequest` go. The host bounds the length and characters of `kind` and `id`.
- **The server side is generic.** One tenant migration creates `plugin_item_threads` and `plugin_claims`, copies the rows from `github_threads`, `linear_threads` and `github_reviews`, then drops those three tables. `plugin_items.rs` and `ServerHost` use only the generic tables. Gate: `rg -in "github|linear" crates/jian-server/src` finds only the `builtin_plugins()` registration line, and G1.6 removes the Linear part.

## Provider-leak audit (2026-12-02): what each task closes

The rule is in Global Constraints, under "no provider leaks". The audit found about 24 leaks in the server, 17 in the store, 6 in the protocol, 5 in the channel API, 2 in the runtime, 1 in skills and 1 in import. Each task below must close its share, and its review checks it.

- **Tests (every task).** Generic crates' tests use stub, echo or fake plugins and channels only.
  - A provider's behaviour tests go in its plugin or channel crate.
  - End-to-end tests that need the real server plus a real provider go in `bins/jian-server/tests`. `bins/jian-server` is the composition root, the only crate allowed to name both.
- **G1.5 (in flight).**
  - `plugin_items.rs` imports no plugin crate.
  - Installation tokens are minted in the plugin.
  - Generic `plugin_item_threads` and `plugin_claims` replace the github tables.
  - The GitHub tests move out of `jian-server`.
  - The `items.rs` docs are neutral.
- **G1.6 (Linear).**
  - These go: server `linear.rs`, `plugins/linear.rs`, the `/v1/linear/*` routes, protocol `linear.rs` with its generated TS, `linear_threads`, and the Linear account-name index.
  - Linear connects only through the generic connect flow and generic items.
  - `start` is an item action.
- **G1.7 (registry).**
  - `jian-server` takes the plugin registry injected from `bins/jian-server`. The server's Cargo.toml has no plugin or channel crate dependency.
  - `MCP_ID` naming in the server goes. The MCP-specific create route becomes plugin-declared connect settings, or stays only if it is generic.
  - Per-provider unique account-name indexes become a plugin-declared `unique_account_names` flag.
- **G1.8 (channels).**
  - `ChannelKind` becomes an opaque registered string.
  - The provider CHECK lists in migrations 0028 and 0030 and in `people.rs` / `threads.rs` validate against the registry instead.
  - Slack OAuth and events move into `jian-channel-slack` behind a generic channel connect and webhook hook. That covers `public_url` Slack methods, the `slack-events-api` feature and `Settings.slack`.
  - The `channel_hub` Slack special case, the Telegram secret header in `channel_push.rs`, and the "only Telegram and Discord take a bot token" rule in `channel_routes.rs` and `people_tools.rs` become channel-declared credential schemas, ingress headers and help.
  - The Slack indexes in migration 0031 and `slack_accounts_in_workspace` become a channel-declared multi-account-per-address rule with a generic `accounts_by_address`.
  - The doc-only WhatsApp-isms in `jian-channel-api` go.
- **G1.9 (new): skill sources are generic.**
  - `jian-skills` gets a generic Git source: a repository URL, a path and a ref, fetched over HTTPS git or an archive. No GitHub API and no GitHub rate-limit codes. It works for any host.
  - Store `origin IN ('user','github')` becomes `source_kind`/`source_ref` through a forward migration.
  - The protocol `SkillOriginView::Github` and `ImportSkillRequest.repo` become `source {kind, ref}`.
  - The server's `skills_github_base` and `GithubSource` go.
  - The desktop `ImportSkillDialog`/`lib/skills.ts` take a repository URL.
- **G1.10 (new): model-provider specifics live in `jian-llm`.**
  - These go into `jian-llm` capabilities: the model-family heuristics in `account_models.rs`, the ChatGPT/Codex sign-in and Claude setup-token rules in `providers.rs`, `codex_login.rs` and `llm_access.rs`, the store's `is_chatgpt_sign_in`, and the runtime's branches on `ProviderKind::Anthropic`/`OpenAi` (stream, prompt).
  - The `ProviderKind` vocabulary in `jian-core` stays.
- **G2.1–G2.4.**
  - Doc scrubs that are left over.
  - Rename "workspace" meaning tenant.
  - Neutral examples in the `jian-runtime` `catalog.rs`/`search.rs` tool-search text, and synthetic fixtures in `catalog_tests.rs`.
  - The `jian-import` doc mention.
- **Accepted as generic.**
  - The `jian-runtime` `guard.rs` shell-safety patterns (gh, heroku, fly, vercel) name CLI programs on a machine, not integrations.
  - `jian-remote` self-update from release assets is distribution infrastructure; rename it to "release source" in G2.
  - `project_repositories`, which is generic git.
  - Desktop UI may show per-plugin and per-channel screens. Part D redesigns them.

---

# Regras das ondas paralelas

> TMPDIR/df valem só na máquina do dono (SSD externo). Na nuvem, ignore essa linha.

# Rules for the parallel wave (G2.5 and G3 tasks) — binding

- You work ONLY in your own worktree (path given in your dispatch), on your own branch. Never touch another worktree, the main Jian checkout, or feat/cloud-control-plane. Three other agents work in parallel in sibling worktrees.
- Before any cargo command: `export TMPDIR=<your worktree>/target/tmp CARGO_INCREMENTAL=0`. Before a large build run `df -h /Volumes/Data`; if free space is below 40 GiB, delete only your own worktree's `target/debug/incremental` and say so in the report. Nothing outside the SSD.
- Migration numbers: only the number given in your dispatch, if any.
- Checks (owner ruling R40): `cargo check` and `cargo clippy --all-targets --locked -- -D warnings` for the touched crates on both editions (default and `--no-default-features --features cloud`), `cargo check --workspace --all-targets --locked`, `cargo fmt --all --check`, `make protocol-check` if the protocol changed, desktop tsc/biome if apps/jian changed. Run ONLY the tests you wrote or changed (nextest filtered by name/file; add `--profile ci` when one is in the slow list of `.config/nextest.toml`, or the filter finds nothing). The full suite (`--profile ci`) runs once after the wave merges.
- No provider leaks (global-constraints.md, last section): paste the provider-vocabulary grep over the generic crates you touched.
- One commit on your branch, conventional message, NO AI attribution. Rust 1.99.1 pinned. Never spawn subagents. Keep a progress note at the top of your report. If a decision is needed beyond your brief + the amendments, stop and report NEEDS_CONTEXT.
- Also run `RUSTDOCFLAGS="-D warnings" cargo doc -p <touched crates> --no-deps --locked`.
