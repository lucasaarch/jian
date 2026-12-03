# Gateway Boundaries and Relay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `jian-server` knows no provider; GitHub, Linear and the Slack channel connect through a Jian-owned OAuth relay (a new `jian-relay` service in the same repo), and phones reach any gateway through that relay with an end-to-end Noise channel.

**Architecture:** G1 gives plugins and channels a generic connect/webhook surface and moves provider code into their crates. G2 reorganizes `jian-store`, `jian-runtime`, `jian-server` and `jian-protocol` into domain folders with no behaviour change. G3 adds the relay contract and gateway relay mode against an in-process fake; G4 builds the real relay and swaps the fake for it; G5 adds the phone tunnel over the relay's single `/v1/link` socket.

**Tech Stack:** Rust 1.99.1, axum 0.8, sqlx 0.9 (Postgres), tokio-tungstenite 0.29, ts-rs (protocol TS), `snow` (Noise), `jian_testkit::TwoTenants`.

**Spec:** `docs/superpowers/specs/2026-12-02-gateway-boundaries-and-relay-design.md` (in this worktree). Executors read it; its builder-check answers and the owner's answers are binding.

**Where the work happens:** the Jian monorepo worktree `/Volumes/Data/Developer/Jian/jian/.worktrees/cloud-control-plane` (branch `feat/cloud-control-plane`), after P1 (a `jd_` token acts as the owner; `is_owner` = Owner|Session|Device) and C3 (old account tables dropped, `LOCAL_OWNER` removed, platform migrations through 0014). All paths below are relative to that worktree. The gateway is single-user with no accounts.

## Global Constraints

- Rust 1.99.1 is pinned. Rules in `AGENTS.md`, `crates/AGENTS.md`, `crates/CLAUDE.md`: modules near 400 lines; `foo.rs` beside `foo/`, never `mod.rs`; `///` on every `pub` item; no `unwrap`/`expect`/`panic!` outside tests; one `thiserror` enum per crate; `anyhow` only in `bins/`; libraries never read the environment; secrets only through the vault and `jian_store::secrets::Secret`, never logged.
- **Standard gate** (every task ends with it, on the crates the task touched, plus the workspace check):
  - `cargo nextest run --locked -p <crates>`
  - `cargo clippy -p <crates> --all-targets --locked -- -D warnings` for the default build and with `--no-default-features --features cloud` (the `local` edition was removed with the embedded desktop gateway)
  - `cargo fmt --all --check`
  - `cargo check --workspace --all-targets --locked`
  - `make protocol-check` when `crates/jian-protocol` changed (it regenerates `packages/protocol` with `cargo test -p jian-protocol --features ts-export`, fails on any diff or untracked file, then runs `tsc`).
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

## Phase G1: provider boundaries

Order inside G1 is fixed: the mechanism (G1.1, G1.2), then each provider onto it. The bring-your-own-app connect flows are deleted here, not moved; between G1 and G3 GitHub, Linear and Slack cannot be connected, and tests seed accounts through the store (see the helper in G1.5).

### Task G1.1: Plugin API: connect flow, relay-verified routes, item events

**Files:**
- Modify: `crates/plugins/jian-plugin-api/src/{plugin.rs,host.rs,route.rs,error.rs,lib.rs}`
- Create: `crates/plugins/jian-plugin-api/src/connect.rs`
- Modify: `crates/plugins/jian-plugin-echo/src/lib.rs` (a connect implementation to drive tests)
- Test: `crates/plugins/jian-plugin-api/tests/connect.rs` (with an in-memory `ConnectHost`)

**Interfaces:**
- Produces, in `connect.rs`:
  - `pub struct ConnectStart { pub account_ref: String, pub name: String, pub return_to: String, pub settings: Value }`
  - `pub struct Started { pub open_url: String }`
  - `pub struct ConnectFinish { pub account_ref: String, pub handle: Option<String>, pub params: Value }`
  - `pub struct PendingConnect { pub account_ref: String, pub verifier: Option<Secret>, pub return_to: String, pub data: Value }`
  - `pub struct NewAccount { pub name: String, pub kind: String, pub config: Value, pub secret: Option<Secret> }`
  - `pub trait ConnectHost: Send + Sync` with `create_account(&self, NewAccount) -> BoxFuture<Result<AccountRef, HostError>>`, `remember(&self, PendingConnect) -> BoxFuture<Result<(), HostError>>`, `recall(&self, account_ref: &str) -> BoxFuture<Result<Option<PendingConnect>, HostError>>` (one-time: recall deletes), `http(&self, HttpRequest) -> BoxFuture<Result<HttpResponse, HostError>>`
  - `pub struct ConnectContext<'a>` wrapping `&dyn ConnectHost` plus the plugin's `Permission`s, with the same-named methods (`create_account` needs `Permission::Accounts`, new; `http` needs `Permission::Http`).
- Produces, in `plugin.rs`, on `Plugin` (defaults answer `PluginError::Unsupported`):
  - `fn connect_start<'a>(&'a self, ctx: &'a ConnectContext<'a>, request: ConnectStart) -> BoxFuture<'a, Result<Started, PluginError>>`
  - `fn connect_finish<'a>(&'a self, ctx: &'a ConnectContext<'a>, request: ConnectFinish) -> BoxFuture<'a, Result<AccountRef, PluginError>>`
  - `fn external_id(&self, request: &WebhookRequest) -> Option<String>` and `fn delivery_id(&self, request: &WebhookRequest) -> Option<String>` (defaults `None`; the account config key `externalId` is what `external_id` is matched against)
- Produces, in `route.rs`: `Verification` becomes `{ Session, Relay }`; `Hmac` and `Encoding` are deleted (the relay verifies provider signatures).
- Produces, in `host.rs`: `AgentEvent` gains `pub item: Option<ItemRef>` and `pub agent: Option<AgentId>`; `pub struct ItemRef { pub kind: String, pub scope: String, pub number: u64 }`; `AccountContext::claim_once(&self, key: &str) -> Result<bool, PluginError>` and `release_claim(&self, key: &str)`, both behind new `Permission::Claims`, backed by new `PluginHost::claim_once/release_claim`.

- [ ] **Step 1: Write the failing tests** in `tests/connect.rs`: `connect_start_without_the_permission_is_refused` (asserts `PluginError::NotPermitted(Permission::Accounts)` from `create_account`), `recall_is_one_time` (second `recall` is `None`), `a_plugin_without_connect_answers_unsupported`.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-plugin-api` and see the three fail to compile.
- [ ] **Step 3: Implement** the types above in `connect.rs`, extend `Plugin`/`PluginHost`/`Permission`/`PluginError::Unsupported`, update `lib.rs` re-exports and the crate docs (the `webhook-routes` paragraph now says ingress is relay-verified). The echo plugin implements `connect_start` (returns `open_url = return_to + "?handle=echo"`, remembers a pending) and `connect_finish` (creates an account named `name`).
- [ ] **Step 4: Run** the gate for `jian-plugin-api`, `jian-plugin-echo`, and `cargo check --workspace --all-targets --locked` (the other plugin crates and the server will fail to compile on the `Hmac` removal; fix their `routes()` declarations to `Verification::Relay` in the same commit, without behaviour change).
- [ ] **Step 5: Commit** `feat(plugin-api): connect flow, relay-verified routes and item events`.

### Task G1.2: Generic connect routes and the pending-connect store

**Files:**
- Create: `crates/jian-store/migrations/tenant/<next free>_pending_connects.sql` (`pending_connects(account_ref text pk, plugin text, verifier bytea null, return_to text, data jsonb, expires_at timestamptz)`), `crates/jian-store/src/pending_connects.rs`
- Create: `crates/jian-server/src/plugin_connect.rs` (moved into `connectors/` by G2.3)
- Modify: `crates/jian-server/src/{lib.rs,plugins.rs}` (a `ConnectHost` impl on a new `ServerConnect<'a>`), `crates/jian-protocol/src/connectors.rs`
- Test: `crates/jian-store/tests/pending_connects.rs`, `crates/jian-server/tests/gateway/plugin_connect.rs`; edit `tests/gateway/isolation.rs`

**Interfaces:**
- Consumes: G1.1 `ConnectHost`, `ConnectContext`, `ConnectStart`, `ConnectFinish`.
- Produces (store): `Database::put_pending_connect(&self, ctx: &TenantCtx, pending: &NewPendingConnect) -> Result<(), StoreError>` and `Database::take_pending_connect(&self, ctx, account_ref: &str) -> Result<Option<PendingConnect>, StoreError>` (deletes; expired rows are `None`, TTL `PENDING_CONNECT_TTL = 10 minutes`).
- Produces (protocol, `connectors.rs`): `ConnectStartRequest { name, return_to, settings }`, `ConnectStartedView { open_url, account_ref }`, `ConnectFinishRequest { account_ref, handle: Option<String>, params: Value }`; the finish answer is the existing `ConnectorAccountView`.
- Produces (routes): `POST /v1/plugins/{plugin}/connect` and `POST /v1/plugins/{plugin}/connect/finish`, owner-only (`Principal::is_owner`).

- [ ] **Step 1: Write failing tests.** Store: `a_pending_connect_expires_after_ten_minutes` (manual time), `a_pending_connect_of_one_tenant_is_invisible_to_another` (`TwoTenants`). Gateway: `start_mints_an_account_ref_and_finish_creates_the_account`, `return_to_outside_the_public_url_is_a_400`, `finish_with_an_unknown_or_used_account_ref_is_a_404_and_creates_nothing`, `a_machine_token_cannot_connect` (403), `an_unknown_plugin_is_a_404`, using the echo plugin.
- [ ] **Step 2: Run** them; expect compile failures.
- [ ] **Step 3: Implement** the migration and store functions; the handlers `start`/`finish` in `plugin_connect.rs`. `start` mints `account_ref` (random, 128 bits, URL-safe), checks `return_to` is under `AppState.public_url` or the panel origin (reuse `PublicUrl`), calls `connect_start`, answers `ConnectStartedView`. `finish` requires an unexpired pending of that plugin, calls `connect_finish`, deletes the pending on success and on refusal. `ServerConnect` stores pendings through the new store functions and creates accounts through `create_connector_account`.
- [ ] **Step 4: Add** both routes to `ROUTES` and `ROUTE_TESTS` (name the tests above), and a `TwoTenants` case: tenant B cannot finish tenant A's `account_ref`.
- [ ] **Step 5: Gate** on `jian-store jian-server jian-protocol jian-plugin-api`, with `make protocol-check`. **Commit** `feat(server): generic plugin connect routes`.

### Task G1.3: MCP connects through the generic flow

**Files:**
- Modify: `crates/plugins/jian-plugin-mcp/src/{lib.rs,oauth.rs}`, `crates/jian-server/src/{mcp_servers.rs,lib.rs}`, `crates/jian-protocol/src/mcp.rs`
- Test: `crates/jian-server/tests/gateway/mcp_servers.rs`

**Interfaces:**
- Consumes: G1.1 `Plugin::connect_start/connect_finish`, G1.2 routes.
- Produces: the MCP plugin implements both, moving today's `login_start`/`login_finish` logic (discovery, DCR, PKCE) into `oauth.rs` behind them; `ConnectStart.settings` carries `{url, transport}`. `POST /v1/mcp-servers` stays for token/no-auth servers. Removed: `POST /v1/mcp-servers/{id}/login` and `/login/finish` and their protocol types.

- [ ] **Step 1: Port** the existing login tests in `mcp_servers.rs` to the generic routes (`POST /v1/plugins/mcp/connect` then `/connect/finish`); keep every assertion. They fail first.
- [ ] **Step 2: Implement** the plugin methods; delete the two server handlers, their `ROUTES`/`ROUTE_TESTS` lines and protocol types.
- [ ] **Step 3: Gate** with `make protocol-check`; **commit** `refactor(mcp): sign in through the generic connect flow`.

### Task G1.4: Plugin webhook delivery (one job kind)

**Files:**
- Create: `crates/jian-server/src/plugin_webhook.rs`
- Modify: `crates/jian-server/src/{lib.rs,public_url.rs,plugins.rs}`, `crates/jian-server/Cargo.toml`, `bins/jian-server/Cargo.toml`, `bins/jian-server/src/desktop.rs`, `crates/jian-testkit/src/coverage.rs`
- Delete: `crates/jian-server/src/{github_webhook.rs,linear_webhook.rs}` and routes `/v1/public/github/webhook/{tenant}`, `/v1/public/linear/webhook/{tenant}` (their `ROUTES`, `ROUTE_TESTS`, tests and `PublicUrl::{github_webhook,linear_webhook}`)
- Test: `crates/jian-server/tests/gateway/plugin_webhook.rs` (replaces `github_webhook.rs`, `linear_webhook.rs` and their `JOB_KINDS` entries)

**Interfaces:**
- Consumes: G1.1 `Plugin::external_id`, `Plugin::delivery_id`, `Plugin::handle`.
- Produces: `pub const PLUGIN_WEBHOOK_KIND: &str = "plugin.webhook"`; `pub struct Delivery { pub plugin: String, pub headers: Vec<(String, String)>, pub body: Vec<u8> }`; `pub async fn deliver(db: &Database, tenant: &TenantId, delivery: Delivery) -> Result<Delivered, DeliverError>` where `Delivered { queued: usize }` (accounts matched by `config["externalId"] == plugin.external_id(..)`); `pub struct PluginWebhookHandler` implementing `JobHandler`, which builds the `AccountContext` and calls `Plugin::handle`. One job per matching account, idempotency key `"{plugin}:{delivery_id}:{account_id}"`. The server features `github-app` and `linear-webhooks` become one capability `plugin-webhooks` (editions self-hosted and cloud; not local), in both `Cargo.toml` files.

- [ ] **Step 1: Write failing tests:** `a_delivery_queues_one_job_per_matching_account` (two accounts with the same `externalId`, one other), `redelivery_queues_nothing_new` (same delivery twice → 1 job per account), `a_delivery_for_no_account_queues_nothing`, `a_job_runs_as_its_own_tenant` (the `JOB_KINDS` proof for `plugin.webhook`), using a stub plugin registered in the test.
- [ ] **Step 2: Implement** `deliver` and the handler; replace the two `JOB_KINDS` entries with `("plugin.webhook", "jian-server/tests/gateway/plugin_webhook.rs: a_job_runs_as_its_own_tenant")`; register the one handler in `bins/jian-server/src/desktop.rs`.
- [ ] **Step 3: Gate** (all three feature sets: the capability rename is the risk); **commit** `refactor(server): one plugin.webhook job instead of per-provider routes`. GitHub and Linear are not delivered until G1.5/G1.6 re-implement their `handle`; the old webhook tests are removed in this commit.

### Task G1.5: GitHub leaves the server

**Files:**
- Delete from server: `github.rs`, `github_app.rs`, `github_git.rs`, `github_items.rs`, `github_review.rs` (after their useful parts move), feature `github-app`
- Modify: `crates/plugins/jian-plugin-github/src/{lib.rs,account.rs,config.rs,webhook.rs,review.rs,git.rs}`, `crates/plugins/jian-plugin-api/src/{plugin.rs,tool.rs}`, `crates/jian-server/src/{item_threads.rs,plugins.rs,lib.rs}`, `crates/jian-protocol/src/github.rs`
- Create: `crates/jian-server/src/plugin_items.rs` (generic item threads and reviews)
- Test: `crates/jian-server/tests/gateway/{github.rs,github_items.rs,github_items_events.rs}`, `crates/jian-server/tests/github_git.rs`, `crates/plugins/jian-plugin-github/tests/handle.rs`; test helper `seed_account` in `tests/gateway/support.rs`

**Interfaces:**
- Consumes: G1.1 item events, `claim_once`; G1.4 `deliver`.
- Produces (plugin-api): `Plugin::item(&self, ctx: &AccountContext, request: ItemRequest) -> BoxFuture<Result<ItemInfo, ToolError>>` (ids only, never stranger text) with `ItemRequest { kind: String, scope: String, number: u64 }`, `ItemInfo { label: String, url: String }`; `Plugin::machine_command(&self, ctx, tool: &str, input: &Value) -> BoxFuture<Result<MachineCommand, ToolError>>` for tools declared `ToolDef.machine = true`, with `MachineCommand { argv: Vec<String>, env: Vec<(String, Secret)>, mask: Vec<Secret>, cwd_check: Option<String> }`.
- Produces (server): one generic tool runner for `machine` tools in `plugins.rs` (replaces the `github_git` tool; the tool's name `github_git` is unchanged); `POST /v1/plugins/{plugin}/threads`, `GET /v1/plugins/{plugin}/threads` and `POST /v1/plugins/{plugin}/reviews` replace `/v1/github/threads`, `/v1/linear/threads`, `/v1/github/reviews`; `PUT /v1/connector-accounts/{id}` settings carry `reviewAgent` (replaces `/v1/github/installations/{id}/review-agent`); the official-MCP link (`/v1/github/installations/{id}/mcp`) becomes `Plugin::connect_start` settings of the MCP plugin with `borrowFrom` (no GitHub route). Store tables `github_reviews`, `github_threads`, `linear_threads` stay; `ServerHost` maps `ItemRef`/`claim_once` onto them by plugin id in `plugin_items.rs` only.
- Removed: `/v1/github/apps*`, `/v1/github/installations` (create), the manifest flow, the key and webhook secret in `Credentials` (the installation account is seeded by tests, created by relay connect in G3.4), `CreateGithubInstallationRequest` and the App views.

- [ ] **Step 1: Write failing tests:** plugin `handle_emits_pull_request_news_with_an_item_ref`, `handle_asks_the_review_agent_once_per_head_commit` (second call: `claim_once` false, no second event), `handle_releases_the_claim_when_the_event_cannot_be_written`; server `a_thread_started_from_an_item_receives_its_news` (port of `github_items_events.rs`), `news_with_no_linked_thread_reaches_every_agent_that_reaches_the_account`, `github_git_never_uses_another_installations_token` (port).
- [ ] **Step 2: Implement** `GithubPlugin::handle`, `external_id` (payload `installation.id`), `delivery_id` (`X-GitHub-Delivery`, same validity check as today), `item`, `machine_command`; move `translate` logic behind `handle`; keep `webhook::sign`/`verify` for now (G4.4 moves them to the relay). Rewrite `item_threads.rs` + `plugin_items.rs` over the generic hooks; delete the listed server files.
- [ ] **Step 3: Update** `ROUTES`/`ROUTE_TESTS`; delete tests that only served the manifest/installation flow; remove the protocol types and regenerate TS.
- [ ] **Step 4: Gate** (three feature sets, `make protocol-check`); `rg -n "github" crates/jian-server/src` must hit only `plugin_items.rs` and the `builtin_plugins()` line. **Commit** `refactor(github): provider code moves into jian-plugin-github`.

### Task G1.6: Linear leaves the server

**Files:**
- Delete from server: `linear.rs`, `linear_webhook.rs` (already gone), `plugins/linear.rs` (moved), the `/v1/linear/*` routes
- Modify: `crates/plugins/jian-plugin-linear/src/{lib.rs,oauth.rs,config.rs,webhook.rs,tools.rs}`, `crates/jian-server/src/{plugin_items.rs,lib.rs,plugins.rs}`, `crates/jian-protocol/src/linear.rs`
- Test: `crates/jian-server/tests/gateway/linear.rs`, `crates/plugins/jian-plugin-linear/tests/handle.rs`

**Interfaces:**
- Consumes: G1.5 `Plugin::item`, `ItemRef`; G1.4 delivery.
- Produces: `LinearPlugin` implements `item`, `external_id` (payload `organizationId`), `delivery_id` (`Linear-Delivery`) and `handle`; `set_state`, `comment`, `lookup_issue` from `plugins/linear.rs` become `Api` methods (some also tools) in the crate. Removed: `POST /v1/linear/accounts`, `/login`, `/login/finish`, `/v1/linear/threads` (replaced by G1.5 generic routes), `Credentials.client_id`/`client_secret` and the registration types.

- [ ] **Step 1: Port** the Linear thread and webhook tests to the generic routes and `handle`: `news_goes_to_threads_started_from_the_issue`, `a_stale_webhook_timestamp_is_not_delivered` is dropped (the relay checks it, G4.4) and replaced by `handle_ignores_updates_that_assigned_nobody`.
- [ ] **Step 2: Implement** and delete as above; `rg -n "linear" crates/jian-server/src` hits only `plugin_items.rs` and `builtin_plugins()`.
- [ ] **Step 3: Gate**; **commit** `refactor(linear): provider code moves into jian-plugin-linear`.

### Task G1.7: The plugin host gets its name

**Files:**
- Rename: `crates/jian-server/src/plugins.rs` → `plugin_tools.rs` (the resolver and `PluginTool`) and `plugin_host.rs` (`ServerHost`, `ServerConnect`, `deliver` HTTP helper), `plugins/` folder dissolved; no provider names remain in either
- Modify: `crates/jian-server/src/lib.rs` re-exports (`Plugins`, `ServerHost`, `builtin_plugins` keep their public paths)

- [ ] **Step 1: Move** with `git mv`, split by responsibility so each file is near 400 lines; no signature changes. `borrowed_token` (the MCP `borrowFrom` lookup for GitHub) becomes a generic `Plugin::borrow_token` hook on the GitHub plugin called by `ServerHost` for any account whose config says `borrowFrom`, so the server names no provider.
- [ ] **Step 2: Gate**; **commit** `refactor(server): name the plugin host and tools for what they are`.

### Task G1.8: Slack leaves the server; channel connect is generic

**Files:**
- Delete: `crates/jian-server/src/slack.rs`, `bins/jian-server/src/slack_flags.rs`, `crates/channels/jian-channel-slack/src/{socket.rs,signature.rs}`, `JIAN_SLACK_CLIENT_ID|SECRET|SIGNING_SECRET|APP_TOKEN|REDIRECT_URI`, features `slack-events-api`, routes `/v1/channels/{id}/slack/install`, `/v1/slack/oauth/callback`, `/v1/public/slack/events`, `SLACK_EVENT_KIND`, `PublicUrl::{slack_events,slack_oauth_callback}`
- Modify: `crates/channels/jian-channel-api/src/lib.rs` (+ new `connect.rs`), `crates/channels/jian-channel-slack/src/{lib.rs,oauth.rs,channel.rs}`, `crates/jian-server/src/channel_routes.rs`, `bins/jian-server/src/{main.rs,desktop.rs}`
- Test: `crates/channels/jian-channel-api/tests/connect.rs`, `crates/jian-server/tests/gateway/{channels.rs,slack.rs}`

**Interfaces:**
- Produces (channel-api): `pub trait ChannelConnect: Send + Sync` with `fn start(&self, ctx: &dyn ChannelConnectHost, request: ConnectStart) -> BoxFuture<Result<Started, ChannelError>>` and `fn finish(&self, ctx: &dyn ChannelConnectHost, request: ConnectFinish) -> BoxFuture<Result<ChannelInstall, ChannelError>>`; `ChannelInstall { address: String, bot_user_id: Option<String>, session: Vec<(String, Vec<u8>)> }`; `ChannelKind::connector(self) -> Option<&'static dyn ChannelConnect>`-style registry is the builder's choice but Slack gets none until G3.6.
- Produces (server): `POST /v1/channels/{id}/connect` and `POST /v1/channels/{id}/connect/finish` (owner-only; pending state through G1.2's store) replace the Slack-specific install and callback; per-account webhooks of Telegram, WhatsApp and Discord (`/v1/public/channels/{tenant}/{account}/webhook`) stay and are mounted generically.
- `SlackConfig` keeps only `api_base` (outbound Web API); `jian_channel_slack::open(store, config)` signature stays.

- [ ] **Step 1: Write failing tests:** channel-api `a_channel_without_connect_answers_unsupported`; gateway `connect_for_slack_answers_relay_not_configured` (503, `not_configured`), `connect_is_owner_only`, `no_route_serves_slack_oauth_or_events` (404 on the three removed paths).
- [ ] **Step 2: Implement** the trait, the two routes, the deletions; `editions.rs` `CAPABILITY_ROUTES` loses the Slack and per-provider webhook rows.
- [ ] **Step 3: Gate**; `rg -n "slack" crates/jian-server/src bins/jian-server/src` hits nothing but generic channel code. **Commit** `refactor(channels): Slack leaves the server, channel connect is generic`.

---

### Task G1.9: Skill sources are generic

**Files:**
- Modify: `crates/jian-skills/src/{lib.rs,parse.rs}`.
- Replace `crates/jian-skills/src/github.rs` with `git.rs` (a generic Git source).
- Modify: `crates/jian-store/src/skills.rs`, with a new tenant migration `0054_skill_sources.sql`.
- Modify: `crates/jian-protocol/src/skills.rs`, `crates/jian-server/src/skills.rs`, `crates/jian-server/src/lib.rs` (settings), `bins/jian-server` flags if any.
- Modify: `apps/jian/src/{lib/skills.ts,components/settings/ImportSkillDialog.tsx,SkillsPage.tsx,SkillReader.tsx}`.

**Interfaces:**
- `jian-skills` produces `pub struct GitSource { pub url: String, pub path: String, pub reference: Option<String> }` and `pub async fn fetch(source: &GitSource, http: …) -> Result<FetchedSkill, SkillsError>`.
  - It fetches over plain HTTPS: a git smart-HTTP shallow fetch, or the host's archive URL only when it is derivable without a provider API.
  - It works for any host.
  - It never calls a provider REST API.
  - It has no provider rate-limit error codes. Use generic `unreachable` and `not_found` errors.
- Store: `skills.origin IN ('user','github')` plus `source_repo/path/ref` become `source_kind text` (`'user'|'git'`) and `source_ref jsonb`. The migration copies existing rows (`github` → `git`, with a URL built from the repo) and drops the old columns.
- Protocol: `SkillOriginView::Github` and `ImportSkillRequest.repo` become `source: SkillSourceView { kind, url, path, reference }`.
- Server: `skills_github_base`, `GithubSource` and the `github_*` error codes go.
- Desktop: the import dialog takes a repository URL, a path and an optional ref.

**Steps:**
- [ ] **Step 1:** write these failing tests. Use a local git HTTP fixture or an in-process fake that serves a repository; no network.
  - `a_skill_imports_from_any_git_url`
  - `an_unknown_repository_is_not_found`
  - `the_migration_turns_github_skills_into_git_sources`
- [ ] **Step 2:** implement and run the wave gate (R40).
- [ ] **Step 3:** run the leak grep for `github` over `jian-skills`, `jian-store`, `jian-protocol` and `jian-server`. It must find no skills hits.
- [ ] **Step 4:** commit `refactor(skills): import skills from any git repository`.

### Task G1.10: Model-provider specifics live in jian-llm

**Files:**
- Modify: `crates/jian-llm/src/` (a capabilities module).
- Modify: `crates/jian-server/src/{account_models.rs,providers.rs,codex_login.rs,llm_access.rs}`, `crates/jian-store/src/providers.rs`, `crates/jian-runtime/src/run/{stream.rs,prompt.rs}`, `crates/jian-protocol/src/providers.rs` (docs).

**Interfaces:**
- `jian-llm` exposes per-provider capabilities that the server, store and runtime query:
  - `jian_llm::capabilities(kind: ProviderKind) -> Capabilities`, with fields such as `sign_in: Option<SignIn>` (an OAuth device or setup-token flow, described generically), `prompt_caching: bool` and `stream_quirks`;
  - `jian_llm::model_tier(kind, model: &str) -> Tier`, which replaces the family heuristics.
- The server, store and runtime branch on capabilities, never on `ProviderKind::Anthropic/OpenAi` or on model-name substrings.
- The ChatGPT/Codex sign-in logic itself moves into `jian-llm`. The server keeps generic routes that call it.
- The `ProviderKind` vocabulary in `jian-core` stays.

**Steps:**
- [ ] **Step 1:** port the existing tests of these behaviours, and add `the_server_has_no_model_provider_branches`, a grep-style test or a documented `rg` gate in the report.
- [ ] **Step 2:** implement and run the gate.
- [ ] **Step 3:** commit `refactor(llm): provider specifics behind jian-llm capabilities`.

## Phase G2: domain layout (pure moves and splits)

**Rules for every G2 task.** No behaviour change: no signature, route, wire or SQL change. Public paths stay: crates above re-export moved items from their `lib.rs`, so no other crate is edited except to fix a `use` that cannot be kept. Use `git mv` so history follows. Split a file by responsibility until each part is near 400 lines; names are the builder's. A file with a sibling folder is `foo.rs` + `foo/`. Moved `#[cfg(test)]` modules go with their code.

**Baseline step (first, in every G2 task):** run `cargo nextest run --locked -p <crate> --no-fail-fast` and keep the pass count; the last step runs it again and compares, then runs the Standard gate, then `make protocol-check` (a G2 task must produce no TS diff) and `cargo doc --no-deps -p <crate>` with `-D warnings` via `RUSTDOCFLAGS="-D warnings"`.

### Task G2.1: `jian-store`

**Files:** under `crates/jian-store/src/`.
- Folders (each `foo.rs` keeps the `mod` list and docs): `artifacts/` (`artifacts`, `artifact_edits`, `artifact_folders`, `artifact_password`, `artifact_sharing`), `legacy/` (`legacy_artifacts`, `legacy_memories`, `legacy_schedules`, `legacy_skills`, `legacy_threads`), `projects/` (`projects`, `project_files`, `project_repos`, `project_threads`), `people/` (`people`, `people_notes`), `memories/` (`memories`, `memory_links`, `memory_recall`), `agents/` (`agents`, `agent_config`, `agent_events`), `jobs/` (already exists; `jobs_*` files join it), `tools/` (`tool_loads`, `tool_results`), `item_links/` (`github_reviews`, `github_threads`, `linear_threads`: they stay in the store; see Open points).
- Splits: `messages.rs` (796), `agent_events.rs` (726), `schedules.rs` (684), `runs.rs` (639), `connectors.rs` (622), `skills.rs` (621) into responsibility parts; `subagents.rs` (590) and `artifacts.rs` (579) only if still over 500 after the move.
- Test: existing tests; no new ones.

- [ ] **Step 1: Baseline** (see rules). **Step 2: Move and split**, then fix `mod` lines and `pub use` so `jian_store::<Item>` paths are identical (`cargo check --workspace --all-targets --locked` proves it). **Step 3: Verify** `wc -l crates/jian-store/src/**/*.rs` shows no file over ~450 lines other than `#[cfg(test)]`-only files. **Step 4: Gate and commit** `refactor(store): domain folders and smaller modules`.

### Task G2.2: `jian-runtime`

**Files:** under `crates/jian-runtime/src/`.
- `tools/` receives `artifact_tools`, `ask_tools`, `code_tools`, `machine_tools`, `memory_tools`, `objective_tools`, `plan_tools`, `result_tools`, `schedule_tools`, `subagent_tools`, `summary_tools`, `wake_tools`, beside the existing `tools.rs`; tests files (`catalog_tests`, `code_tests`, `guard_tests`) move next to the module they test.
- Splits: `run.rs` (783, joins the existing `run/`), `in_run.rs` (714), `artifact_tools.rs` (600).

- [ ] Steps as G2.1 (baseline, move and split keeping `jian_runtime::<Item>` paths, verify sizes, gate, commit `refactor(runtime): tools folder and smaller run modules`).

### Task G2.3: `jian-server`

**Files:** under `crates/jian-server/src/`, target layout (names after G1: `plugin_connect`, `plugin_webhook`, `plugin_items`, `plugin_tools`, `plugin_host` land in `connectors/`):
```
http/ (auth guard rate public_url panel listener, + router.rs)   agents/   threads/   runs/ (run_job split, wake_job/, compact_job, auto_continue, working)
schedules/   artifacts/ (artifact_office split, export, public, pass, share, frame, folders, events)   projects/ (files repos events)
skills/   people/ (routes, tools)   channels/ (hub, intake, routes, push, session, outbound)
connectors/ (accounts, mcp_servers, agent_mcp, plugin_*)   machines/ (hub worker_ws machine_exec slots/ thread_machine)
llm/ (llm_access providers account_models codex_login agent_model usage)   events/ (bus, client_ws/)   jobs/
```
Remaining one-offs (`attachments`, `memories`, `objectives`, `subagents`, `summary`, `workspace`, `browser_tools`, `computer_tools`, `pointer`) go to the nearest domain (`browser_tools` and `computer_tools` to `machines/`; `memories`, `objectives`, `subagents` to `agents/`; `attachments`, `summary` to `threads/`; `workspace`, `pointer` to `projects/`).
- `lib.rs` keeps the `mod` list, `pub use` and `AppState`; `router`, `router_with` and the hand-kept `ROUTES` move to `http/router.rs` (re-exported as `jian_server::{router, router_with, ROUTES}`), each domain exposes `pub(crate) fn routes() -> Router<AppState>`, and `router` only merges them. A domain's body-limit layers (`DefaultBodyLimit` for the small, record, text, upload and public groups) travel with its `routes()`.
- Splits: `run_job.rs` (850), `artifact_office.rs` (788), plus any file over ~450 after the move.
- Tests: `tests/gateway/*` untouched; `isolation.rs` is the proof that the route set is intact.

- [ ] **Step 1: Baseline**, and record the route set: `cargo test -p jian-server --test gateway isolation` passes before and after. **Step 2: Move domain by domain** (compile after each), then lift `router`. **Step 3: Verify** that `ROUTES` is byte-identical (`git diff` shows only a file move for that table) and that each body-limit value is still next to the same routes (`rg -n "DefaultBodyLimit" crates/jian-server/src` listing before/after is identical modulo path). **Step 4: Gate (three feature sets) and commit** `refactor(server): domain folders and per-domain routers`.

### Task G2.4: `jian-protocol`

**Files:** under `crates/jian-protocol/src/`: `connectors/` (`connectors.rs` + `mcp`, `github`, `linear`), `runs/` (`runs` + `wake`, `subagents`), `llm/` (`providers` + `quotas`); `lib.rs` re-exports `github`, `linear`, `mcp`, `wake`, `subagents`, `providers`, `quotas` at their old paths. `threads.rs` (346) stays. Everything else already mirrors a domain.

- [ ] **Steps:** baseline; move; `make protocol-check` must show NO diff under `packages/protocol` (generated names are per type); gate; commit `refactor(protocol): group modules by domain`.

---

### Task G2.5: Plugin-declared tool keywords replace the runtime's synonym table

**Files:**
- Modify: `crates/plugins/jian-plugin-api/src/tool.rs`, adding `ToolDef.keywords: &'static [&'static str]`, default empty, with `///` docs.
- Modify: `crates/jian-runtime/src/search.rs`, and the path that carries a tool's keywords into the search index.
- Modify: `crates/plugins/jian-plugin-github` and `jian-plugin-linear`, which declare keywords on their tools.
- Modify: `crates/jian-runtime/src/catalog_tests.rs`.

**Interfaces:**
- `Index::new` adds a tool's declared keywords to its searchable text.
- `words()` keeps no synonym mapping.
- GitHub declares `pr`/`prs` on every pull tool. GitHub and Linear declare `ticket`/`tickets` on their issue tools.
- Accepted trade-off: MCP tools no longer get global synonyms. Their own text decides what matches.

**Steps:**
- [ ] **Step 1: Tests.**
  - `a_declared_keyword_finds_the_tool`.
  - `the_runtime_has_no_synonyms_of_its_own`: a query word with no declared keyword matches only literally.
  - The `catalog_tests` fixtures use truly neutral vocabulary, not renamed code-host shapes, and declare their own keywords.
  - The real-plugin search expectations move to the plugin crates' tests, or to `bins/jian-server/tests`.
- [ ] **Step 2:** Implement. Run the standard gate and the leak grep, `rg -in "pull|issue|ticket|github|linear" crates/jian-runtime/src`, which must find nothing.
- [ ] **Step 3: Commit.** `refactor(runtime): tools declare their search keywords`.

## Phase G3: gateway relay mode

### Task G3.1: The relay contract in `jian-protocol`

**Files:**
- Create: `crates/jian-protocol/src/relay.rs` + `relay/{connect.rs,token.rs,link.rs}`
- Modify: `crates/jian-protocol/src/lib.rs`; generated `packages/protocol/src/generated/*` via `make protocol-gen`
- Test: `crates/jian-protocol/tests/relay.rs` (serde round trips; `check.ts` gets one relay event)

**Interfaces:**
- Produces: `pub enum Provider { Github, Linear, Slack }` (`as_str`: `github`, `linear`, `slack`); `ConnectStartBody { tenant: String, account_ref: String, code_challenge: String, return_to: String }` → `ConnectStartAnswer { authorize_url: String }`; `ConnectExchangeBody { handle: String, code_verifier: String }` → `Exchanged { tokens: Option<TokenPair>, external: External }` with `TokenPair { access_token, refresh_token: Option<String>, expires_at: Option<i64> }` and `External { Linear{organization_id}, Slack{team_id, bot_user_id, api_app_id}, Github{installation_id: u64, account_login} }` (adjacently tagged); `RefreshBody { refresh_token }` → `TokenPair`; `InstallationTokenBody { installation_id: u64 }` → `InstallationToken { token, expires_at }`; `UnbindBody { external_id: String }`; `RelayEvent { id: String, provider: Provider, tenant: String, headers: Vec<(String, String)>, body: Vec<u8> }`; `LinkMessage` (`Hello{version}`, `Event(RelayEvent)`, `Ack{id}`, with a `#[non_exhaustive]`-free exhaustive enum so G5 adds variants deliberately); `pub const LINK_PATH: &str = "/v1/link"`, `LINK_PROTOCOL_VERSION: u32 = 1`, `MAX_LINK_FRAME_BYTES`; `RelayRefusal { code, message }` (`invalid_return_to`, `handle_expired`, `not_bound`, `refresh_invalid`).

- [ ] **Step 1: Write the failing tests:** `a_relay_event_round_trips_with_a_binary_body`, `an_unknown_provider_is_rejected`, `link_messages_are_exhaustive_in_serde_tags`.
- [ ] **Step 2: Implement** the types (`ts-rs` derives like the siblings; `Vec<u8>` bodies typed `string` base64 in TS through a serde helper).
- [ ] **Step 3: Gate** with `make protocol-check`; **commit** `feat(protocol): the relay contract`.

### Task G3.2: `FakeRelay` in `jian-testkit`

**Files:**
- Create: `crates/jian-testkit/src/relay.rs` (+ `relay/` if over 400 lines)
- Modify: `crates/jian-testkit/{Cargo.toml,src/lib.rs}`
- Test: `crates/jian-testkit/tests/fake_relay.rs`

**Interfaces:**
- Consumes: G3.1 types.
- Produces: `pub struct FakeRelay` with `start() -> FakeRelay`, `url(&self) -> String`, `issue_key(&self, tenants: &[TenantId]) -> String` (the `JIAN_RELAY_KEY` for tests), `script_provider(&self, Provider, ScriptedProvider)` (the code → tokens/external answer, a refresh answer, a `refresh_invalid` switch), `push_event(&self, key: &str, event: RelayEvent)`, `acked(&self) -> Vec<String>`, `unbound(&self) -> Vec<String>`, `drop_link(&self)`. It serves the contract on loopback: connect start/exchange (PKCE and `return_to` origin checked), refresh, GitHub installation tokens (refuses unbound installations), unbind, and `/v1/link` carrying `LinkMessage`.
- Not a second implementation: G4.6 reimplements this API as a wrapper of the real relay and deletes the fake's logic.

- [ ] **Step 1: Write failing tests:** `exchange_checks_the_pkce_verifier`, `a_handle_works_once`, `return_to_outside_the_registered_origin_is_refused`, `an_installation_not_bound_to_the_key_gets_no_token`, `an_unacked_event_is_redelivered_on_reconnect`.
- [ ] **Step 2: Implement** with axum on `127.0.0.1:0`; in-memory state; no Postgres.
- [ ] **Step 3: Gate** (`jian-testkit`); **commit** `test(testkit): an in-process relay fake`.

### Task G3.3: The gateway's relay client, link and ingress

**Files:**
- Create: `crates/jian-server/src/relay.rs` + `relay/{client.rs,link.rs,ingress.rs}`
- Modify: `crates/jian-server/src/{lib.rs,plugin_host.rs}` (`AppState.relay: Option<RelayConfig>`), `crates/plugins/jian-plugin-api/src/{host.rs,plugin.rs}` (relay door), `bins/jian-server/src/{main.rs,desktop.rs}` (flags), `crates/jian-server/Cargo.toml` + `bins/jian-server/Cargo.toml` (capability `relay` in self-hosted and cloud, not local)
- Test: `crates/jian-server/tests/relay_link.rs`, `crates/jian-server/tests/gateway/relay.rs`

**Interfaces:**
- Consumes: G3.1 types, G3.2 `FakeRelay`, G1.4 `deliver`.
- Produces: `pub struct RelayConfig { pub url: String, pub key: Secret }` (built by the binary from `JIAN_RELAY_URL`/`JIAN_RELAY_KEY`; read lazily); `pub struct RelayClient` with `async fn call<B: Serialize, A: DeserializeOwned>(&self, path: &str, body: &B) -> Result<A, RelayError>` (`RelayError::NotConfigured` displays "relay not configured"); `pub async fn run_link(config, db, token: CancellationToken)` (connects to `{url}/v1/link`, reconnects with `jian_channel_api::Backoff`-style backoff, drops events whose `tenant` is not a tenant of this database, calls `deliver`/the channel path, and acks only after the job is queued); plugin-api `Permission::Relay`, `PluginHost::relay(&self, RelayCall { path, body: Value }) -> BoxFuture<Result<Value, HostError>>` and `AccountContext::relay` / `ConnectContext::relay` (the key never reaches a plugin). Without config: `RelayError::NotConfigured`, no link task, boot succeeds.
- Idempotency key of a queued event: `"{provider}:{provider_delivery_id}:{account}"` (G1.4's key; the relay event `id` is only the ack handle).

- [ ] **Step 1: Write failing tests.** `relay_link.rs`: `an_event_is_acked_only_after_its_job_is_queued`, `a_redelivered_event_queues_nothing_new`, `an_event_for_a_tenant_this_database_does_not_hold_is_acked_and_dropped`, `the_link_reconnects_after_the_relay_drops_it`, `a_malformed_frame_closes_the_link_and_it_reconnects`. `gateway/relay.rs`: `connect_without_relay_config_is_503_not_configured_and_the_gateway_boots`.
- [ ] **Step 2: Run** and see them fail.
- [ ] **Step 3: Implement** client, link loop and ingress; wire `bins/jian-server` flags `--relay-url` / `--relay-key` (hidden env value, like the removed Slack flags); spawn `run_link` next to the job runner and cancel it in the drain.
- [ ] **Step 4: Gate** (three feature sets, `make protocol-check` unaffected); **commit** `feat(relay): gateway link, client and ingress`.

### Task G3.4: GitHub in relay mode

**Files:**
- Modify: `crates/plugins/jian-plugin-github/src/{lib.rs,account.rs,config.rs,token.rs,jwt.rs}`, `crates/plugins/jian-plugin-api/src/{host.rs,plugin.rs}`, `crates/jian-server/src/{plugin_host.rs,plugin_webhook.rs}`, `crates/jian-store/migrations/tenant/<next free>_connector_account_state.sql`
- Test: `crates/jian-server/tests/gateway/github_relay.rs`, `crates/plugins/jian-plugin-github/tests/connect.rs`

**Interfaces:**
- Consumes: G3.3 relay door, G1.1 connect flow.
- Produces: `GithubPlugin::connect_start` (relay `connect/github/start`; `open_url` = App install URL) and `connect_finish` (relay `exchange` → `External::Github{installation_id, account_login}`; creates a `KIND_INSTALLATION` account with `config.externalId = installation_id`, no secret); `token::mint` now calls relay `/v1/token/github/installation` (the cache and renew-under-lock in `bearer` are unchanged; `Credentials` loses `private_key`); lifecycle: relay events `installation.suspend|unsuspend|deleted` set account state `active|suspended` or delete it; new plugin-api `Permission::Lifecycle` and `AccountContext::set_state(AccountState)` / `remove()`; `Plugin::removed(&self, ctx)` hook that calls relay `unbind` best-effort. Store: `connector_accounts.state text not null default 'active'`; suspended accounts give no tools and take no events. `jwt.rs` is not used by the gateway after this task (G4.7 moves it to the relay).

- [ ] **Step 1: Write failing tests:** `install_connect_creates_an_installation_account_with_no_key` (assert the vault holds no `privateKey`), `the_installation_token_comes_from_the_relay_and_is_cached`, `suspend_makes_the_account_inert_and_unsuspend_revives_it`, `uninstall_deletes_the_account`, `removing_an_account_unbinds_at_the_relay`, `two_calls_with_an_expired_token_make_one_relay_request`.
- [ ] **Step 2: Implement**; remove `private_key`/`app_id` from config types and from every test fixture.
- [ ] **Step 3: Gate; commit** `feat(github): connect, tokens and lifecycle through the relay`.

### Task G3.5: Linear in relay mode

**Files:**
- Modify: `crates/plugins/jian-plugin-linear/src/{lib.rs,oauth.rs,account.rs,config.rs}`, `crates/jian-server/src/plugin_host.rs` (the "needs reconnect" status), `crates/jian-protocol/src/connectors.rs` (`ConnectorAccountView.status: active | suspended | needs_reconnect`)
- Test: `crates/jian-server/tests/gateway/linear_relay.rs`

**Interfaces:**
- Consumes: G3.3, G3.4 `AccountState` (gains `NeedsReconnect`).
- Produces: `connect_start` keeps the PKCE verifier in the pending (`PendingConnect.verifier`), `connect_finish` calls relay `exchange` and stores `{access_token, refresh_token, expires_at}` in the vault plus `config.externalId = organizationId`; `oauth::bearer` refreshes through relay `/v1/token/linear/refresh` under `update_secret` and persists the rotated pair; a relay failure keeps the stored pair and retries on the next call; `refresh_invalid` sets `NeedsReconnect`.

- [ ] **Step 1: Write failing tests:** `connect_stores_the_tokens_and_the_organization`, `a_refresh_rotates_and_persists_the_pair_under_the_lock`, `a_relay_failure_keeps_the_old_pair_and_the_next_call_retries`, `an_invalid_refresh_token_marks_the_account_needs_reconnect`.
- [ ] **Step 2: Implement** and delete the client id/secret code paths; **Step 3: Gate; commit** `feat(linear): connect and refresh through the relay`.

### Task G3.6: Slack channel in relay mode

**Files:**
- Modify: `crates/channels/jian-channel-slack/src/{lib.rs,oauth.rs,channel.rs,wire.rs}`, `crates/jian-server/src/channel_routes.rs` + `relay/ingress.rs`, `bins/jian-server/src/desktop.rs`
- Test: `crates/jian-server/tests/gateway/slack_relay.rs`, `crates/channels/jian-channel-slack/tests/relay.rs`

**Interfaces:**
- Consumes: G1.8 `ChannelConnect`, G3.3 link.
- Produces: `SlackConnect` implements `ChannelConnect` through the relay (`ChannelInstall.address = team_id`, session key `bot_token`); relay Slack events reach the matching account's `receive_verified_push` (accounts matched by `provider_address = team_id` and `api_app_id`), one copy per bound tenant; `url_verification` and the 3-second ack are the relay's (never reach the gateway); interactive payloads and slash commands arrive as events and are ignored by the channel until a feature uses them; outbound Web API stays direct with the stored token.

- [ ] **Step 1: Write failing tests:** `connect_installs_the_bot_token_and_the_workspace_address`, `an_event_reaches_only_the_account_of_its_workspace_and_tenant`, `an_event_for_a_conversation_the_account_is_not_set_up_for_is_ignored`, `no_signing_secret_or_socket_mode_remains` (`SlackConfig` has no secret fields).
- [ ] **Step 2: Implement; Step 3: Gate; commit** `feat(slack): channel install and events through the relay`.

### Task G3.7: Removal sweep and editions

**Files:** whatever the greps below find; `README`/docs under `docs/`, `Makefile`, `crates/jian-server/tests/gateway/editions.rs`, `bins/jian-server/Cargo.toml`, generated TS.

- [ ] **Step 1: Run** `rg -n "manifest|set_up_webhook|webhook_secret|private_key|client_secret|signing_secret|SLACK_|socket mode|slack-events-api|github-app|linear-webhooks" --glob '!target' --glob '!docs/superpowers/**'` and remove every hit that served only a deleted flow (code, docs, protocol types, generated TS, tests); each remaining hit must be the relay's future code or a comment explaining why it stays.
- [ ] **Step 2: Editions test:** extend `editions.rs` so `relay` is present in self-hosted and cloud and absent in local, and `JIAN_RELAY_*` only appear in `bins/jian-server`.
- [ ] **Step 3: Gate on all three feature sets and `make protocol-check`; commit** `chore: remove the bring-your-own-app flows for good`.

---

## Phase G4: the relay service

### Task G4.1: `jian-relay` scaffold, config and store

**Files:**
- Create: `crates/jian-relay/{Cargo.toml,src/lib.rs,src/error.rs,src/config.rs,src/store.rs,src/store/keys.rs,migrations/0001_keys.sql}`, `bins/jian-relay/{Cargo.toml,src/main.rs}` (empty `main` printing nothing until G4.7)
- Modify: root `Cargo.toml` workspace members, `crates/AGENTS.md` crate list if it names crates
- Test: `crates/jian-relay/tests/keys.rs` (uses `jian_testkit` Postgres)

**Interfaces:**
- Produces: `pub enum RelayError` (the crate's one `thiserror` enum); `pub struct RelayConfig { pub database_url, pub public_origin: String, pub github: Option<GithubApp>, pub linear: Option<OAuthApp>, pub slack: Option<OAuthApp>, pub state_secret: Secret }` with `GithubApp { app_id, private_key: Secret, webhook_secret: Secret, client_id, client_secret: Secret }` and `OAuthApp { client_id, client_secret: Secret, webhook_secret: Option<Secret> }` (built by the binary, never read from env here); `pub struct RelayStore` (public API jian-cloud will use) with `connect(&Pool)`, `migrate()`, `issue_key(&self, label: &str, origin: &str) -> Result<(KeyId, Secret), RelayError>` (stores a SHA-256 hash only), `verify_key(&self, presented: &str) -> Result<Option<KeyId>, RelayError>`, `revoke_key(&KeyId)`, `list_bindings(&KeyId) -> Vec<Binding>`, `revoke_binding(&BindingId)`.

- [ ] **Step 1: Write failing tests:** `a_key_is_stored_only_as_a_hash`, `a_revoked_key_no_longer_verifies`, `the_relay_schema_is_separate_from_the_platform_schema`.
- [ ] **Step 2: Implement** with migration `0001_keys.sql` creating schema `relay` and `relay.keys(id, label, origin, hash, created_at, revoked_at)`.
- [ ] **Step 3: Gate** (`jian-relay`) and `cargo deny check` if `make rust-check` includes it; **commit** `feat(relay): crate, configuration and key store`.

### Task G4.2: Connect for Linear and Slack, and refresh

**Files:**
- Create: `crates/jian-relay/src/connect.rs` + `connect/{state.rs,providers.rs,linear.rs,slack.rs}`, `crates/jian-relay/src/http.rs` (router), `migrations/0002_bindings_and_handles.sql` (`bindings(id, key_id, tenant, provider, external_id, account_ref, created_at)` unique on `(key_id, tenant, provider, external_id)`; `handles(handle, key_id, tenant, provider, code, challenge, expires_at)`)
- Test: `crates/jian-relay/tests/connect.rs` (axum in process, a scripted provider server, Postgres)

**Interfaces:**
- Consumes: G3.1 contract types.
- Produces: `pub fn router(state: RelayState) -> Router`; trait `ProviderApp: Send + Sync` with `authorize_url(&self, state: &str, challenge: &str) -> String`, `exchange(&self, code: &str) -> Result<Exchanged, RelayError>` (returns tokens and external ids and the *proof of access* result), `refresh(&self, refresh_token: &str) -> Result<TokenPair, RelayError>`; Linear and Slack implement it against a configurable API base. Endpoints per the spec: `start` signs `state` (HMAC with `state_secret`) over key id, tenant, account_ref, challenge; the provider callback `GET /v1/callback/{provider}` verifies state and stores the code under a one-time handle (2 minutes) then redirects to `return_to?handle=…`; `exchange` checks PKCE, then binds only when the provider's answer proves the person's own access (Linear: login to that organization; Slack: the authorize done by that person), else `RelayRefusal::not_bound`; N bindings per external id; `unbind` removes the caller's binding only; `return_to` must be under the key's registered `origin`.

- [ ] **Step 1: Write failing tests:** `start_signs_a_state_bound_to_key_tenant_account_ref_and_challenge`, `return_to_outside_the_keys_origin_is_refused`, `a_handle_expires_after_two_minutes_and_works_once`, `exchange_with_the_wrong_verifier_is_refused`, `two_tenants_bind_the_same_organization_independently`, `unbind_by_one_tenant_leaves_the_others_binding`, `an_exchange_that_does_not_prove_access_binds_nothing`, `refresh_with_an_invalid_token_answers_refresh_invalid_and_stores_nothing`.
- [ ] **Step 2: Implement; Step 3: Gate; commit** `feat(relay): OAuth connect, exchange, refresh and unbind`.

### Task G4.3: GitHub connect and installation tokens

**Files:**
- Create: `crates/jian-relay/src/connect/github.rs`, `crates/jian-relay/src/token.rs`
- Test: `crates/jian-relay/tests/github.rs`

**Interfaces:**
- Produces: GitHub `start` returns the App install URL with signed state; GitHub's `setup_url` hits `GET /v1/callback/github`, which first runs user-to-server authorization, then `exchange` checks that `GET /user/installations` lists the installation before binding; `POST /v1/token/github/installation` signs the App JWT (RS256, the algorithm of `jian_plugin_github::jwt`), asks GitHub for an installation token and answers `{token, expires_at}` only for installations bound to the caller's key, else `not_bound`; the relay keeps no token.

- [ ] **Step 1: Write failing tests:** `an_installation_the_person_cannot_list_is_not_bound`, `a_token_is_minted_only_for_a_bound_installation`, `the_relay_stores_no_installation_token` (table dump has none).
- [ ] **Step 2: Implement; Step 3: Gate; commit** `feat(relay): GitHub App install and installation tokens`.

### Task G4.4: Provider webhooks and the outbox

**Files:**
- Create: `crates/jian-relay/src/webhook.rs` + `webhook/{github.rs,linear.rs,slack.rs}`, `crates/jian-relay/src/outbox.rs`, `migrations/0003_outbox.sql` (`outbox(id, key_id, tenant, provider, headers jsonb, body bytea, created_at, claimed_at, claimed_by, acked_at)`)
- Move: `crates/plugins/jian-plugin-github/src/{jwt.rs}` and `webhook::{sign,verify}` to the relay (`git mv`; the gateway no longer uses them), `crates/plugins/jian-plugin-linear/src/webhook.rs` verification to `webhook/linear.rs`
- Test: `crates/jian-relay/tests/webhook.rs`

**Interfaces:**
- Produces: `POST /v1/webhook/{provider}` (the one URL per provider app); verification with Jian's secret (GitHub `X-Hub-Signature-256`, Linear `Linear-Signature` plus a recent `webhookTimestamp`, Slack signature plus `api_app_id`); external id mapping (GitHub `installation.id`, Linear `organizationId`, Slack `team_id`); one outbox row per bound tenant, each its own event id; `NOTIFY relay_outbox`; Slack `url_verification` answered inline and the 3-second ack given before enqueue; GitHub installation lifecycle payloads are enqueued as events too.

- [ ] **Step 1: Write failing tests:** `a_bad_signature_writes_nothing_and_answers_401`, `a_replayed_linear_timestamp_is_refused`, `one_delivery_makes_one_row_per_bound_tenant`, `a_payload_of_an_unbound_external_id_makes_no_row`, `slack_url_verification_never_reaches_the_outbox`.
- [ ] **Step 2: Implement; Step 3: Gate** (`jian-relay jian-plugin-github jian-plugin-linear jian-server`); **commit** `feat(relay): provider webhooks into the outbox`.

### Task G4.5: The `/v1/link` socket and delivery

**Files:**
- Create: `crates/jian-relay/src/link.rs` + `link/{socket.rs,claim.rs}`
- Test: `crates/jian-relay/tests/link.rs`

**Interfaces:**
- Consumes: G3.1 `LinkMessage`, G4.4 outbox.
- Produces: `GET /v1/link` (WebSocket, authenticated with the relay key; bad key is a 401 before upgrade); claims rows with `FOR UPDATE SKIP LOCKED` per key and sends each to exactly one connected socket of that key, load-balanced; ack by event id marks it done; unacked rows go back to the queue after 60 s and are deleted after 24 h; frames over `MAX_LINK_FRAME_BYTES` or unparseable close the socket with a reason; a socket never receives rows of another key.

- [ ] **Step 1: Write failing tests:** `an_event_goes_to_exactly_one_socket_of_the_key`, `an_unacked_event_is_redelivered_after_sixty_seconds_to_any_socket_of_the_key` (manual clock), `rows_older_than_twenty_four_hours_are_dropped`, `two_relay_instances_never_deliver_the_same_row_twice` (two `RelayState`s on one database), `a_socket_of_one_key_never_sees_another_keys_events`, `an_oversized_frame_closes_the_socket`.
- [ ] **Step 2: Implement; Step 3: Gate; commit** `feat(relay): the link socket with at-least-once delivery`.

### Task G4.6: The real relay replaces the fake

**Files:**
- Modify: `crates/jian-testkit/{Cargo.toml,src/relay.rs}` (same public API as G3.2, now backed by `jian-relay` over a test Postgres plus scripted `ProviderApp`s), `crates/jian-relay/src/connect/providers.rs` (a `ScriptedProvider` under a `testing` feature)
- Delete: the fake's own HTTP logic
- Test: no gateway test changes; `crates/jian-testkit/tests/fake_relay.rs` keeps passing unchanged

- [ ] **Step 1: Run** the G3 gateway suites (`github_relay`, `linear_relay`, `slack_relay`, `relay_link`) against the new `FakeRelay`; they must pass without edits. **Step 2: Gate; commit** `test(testkit): drive the gateway tests with the real relay`.

### Task G4.7: The `jian-relay` binary

**Files:**
- Modify: `bins/jian-relay/{Cargo.toml,src/main.rs}`, `Makefile`, `.github/workflows/*` (add the crate to rust checks), a `bins/jian-relay/Dockerfile` next to `bins/jian-server/Dockerfile`
- Test: `bins/jian-relay/tests/boot.rs`

**Interfaces:** `main` reads environment and flags (`JIAN_RELAY_DATABASE_URL`, `JIAN_RELAY_PUBLIC_ORIGIN`, app secrets, `JIAN_RELAY_STATE_SECRET`) with `anyhow` + `.context(..)`, builds `RelayConfig`, migrates, serves `router` plus `GET /health`, drains on SIGTERM.

- [ ] **Step 1: Write failing test:** `the_binary_boots_migrates_and_answers_health`, `a_missing_provider_app_makes_only_that_provider_answer_not_configured`.
- [ ] **Step 2: Implement; Step 3: Gate; commit** `feat(relay): the jian-relay binary`.

---

## Phase G5: the phone tunnel

### Task G5.1: `jian-tunnel` (Noise, framing, no IO)

**Files:**
- Create: `crates/jian-tunnel/{Cargo.toml,src/lib.rs,src/error.rs,src/keys.rs,src/pairing.rs,src/session.rs,src/frame.rs}`
- Modify: root `Cargo.toml` (`snow` in `[workspace.dependencies]`)
- Test: `crates/jian-tunnel/tests/handshakes.rs`

**Interfaces:**
- Produces: `StaticKey`/`PublicKey` newtypes (`generate()`, `public()`, `Secret`-wrapped private half); pairing (`XX`): `PairingInitiator`/`PairingResponder` state machines that bind the one-time `PairingSecret` as the handshake prologue and reveal the peer's static key after message 3; session (`Noise_IK_25519_ChaChaPoly_BLAKE2s`): `SessionInitiator::new(own: &StaticKey, remote: &PublicKey)`, `SessionResponder::new(own: &StaticKey, is_known: impl Fn(&PublicKey) -> bool)`, both producing `Transport { fn seal(&mut self, &[u8]) -> Result<Vec<u8>, TunnelError>; fn open(&mut self, &[u8]) -> Result<Vec<u8>, TunnelError> }`; `frame`: `Request { id, method, path, headers, body }`, `Response { id, status, headers, body }`, `Stream { id, data }` plus `MAX_FRAME_BYTES`.

- [ ] **Step 1: Write failing tests:** `pairing_exchanges_static_keys_when_the_secret_matches`, `pairing_with_the_wrong_secret_fails`, `a_session_with_known_keys_carries_data_both_ways`, `a_responder_rejects_an_unknown_initiator_key`, `a_flipped_bit_in_a_record_fails_to_open`, `an_oversized_frame_is_refused_before_decryption`.
- [ ] **Step 2: Implement** over `snow`; **Step 3: Gate** (`jian-tunnel`; no `unsafe`, no IO, no clock); **commit** `feat(tunnel): Noise pairing and sessions`.

### Task G5.2: Relay splice and routes

**Files:**
- Create: `crates/jian-relay/src/phone.rs` + `phone/{route.rs,splice.rs}`, `migrations/0004_phone_routes.sql` (`phone_routes(route, key_id, tenant, created_at)`)
- Modify: `crates/jian-protocol/src/relay/link.rs` (`LinkMessage::{Route{route}, Open{stream}, Data{stream, bytes}, Close{stream, reason}}`), `crates/jian-relay/src/link.rs`
- Test: `crates/jian-relay/tests/phone.rs`

**Interfaces:**
- Produces: a gateway announces a route over its link with `LinkMessage::Route`; `GET /v1/phone/{route}` (WebSocket) opens a new stream on a link socket of that key and copies bytes both ways without parsing them; unknown route, offline gateway, frames over `MAX_FRAME_BYTES`, or a closed link close the phone socket with a reason; the relay stores only `(route, key, tenant)`.

- [ ] **Step 1: Write failing tests:** `a_phone_stream_reaches_a_link_socket_of_the_routes_key_only`, `an_unknown_route_is_refused`, `the_relay_forwards_bytes_it_cannot_read` (the test sends random bytes and compares), `a_closed_link_closes_its_phone_streams`, `an_oversized_frame_closes_the_phone_socket`.
- [ ] **Step 2: Implement; Step 3: Gate** (`jian-protocol jian-relay`, `make protocol-check`); **commit** `feat(relay): phone routes and the splice`.

### Task G5.3: Gateway pairing and revocation

**Files:**
- Create: `crates/jian-store/migrations/tenant/<next free>_device_keys.sql` (`devices.noise_public_key bytea null`; the gateway's tenant static key is stored in the vault under owner `tunnel:static`), `crates/jian-server/src/tunnel.rs` + `tunnel/{pairing.rs,link.rs}` (moved into `machines/`-sibling domain `devices/` is not created; `tunnel/` is its own domain folder)
- Modify: `crates/jian-store/src/devices.rs`, `crates/jian-server/src/{lib.rs,relay/link.rs}`, `crates/jian-protocol/src/auth.rs` (or a new `phones.rs`)
- Test: `crates/jian-server/tests/gateway/tunnel_pairing.rs`; edit `tests/gateway/isolation.rs`

**Interfaces:**
- Consumes: G5.1 pairing types, G5.2 `LinkMessage::Open`.
- Produces: `POST /v1/phones/pairing` (owner-only: owner, session or phone token) → `PairingOffer { route: String, gateway_key: String, secret: String, expires_at }` (route id = relay key id + tenant, secret valid 5 minutes, single use); on a stream the gateway runs the XX handshake as responder, then reads the phone's own static public key inside the channel, calls `issue_device` and answers the `jd_` token and the gateway's key through the channel; `DELETE /v1/phones/{id}` removes the token and the key; `Database::set_device_key`/`device_key_known(&TenantCtx, &PublicKey)`.

- [ ] **Step 1: Write failing tests:** `pairing_issues_a_device_token_only_inside_the_channel`, `a_pairing_secret_works_once_and_expires_after_five_minutes`, `a_pairing_secret_of_one_tenant_is_useless_against_another`, `revoking_a_phone_removes_its_token_and_key`, `a_machine_token_cannot_start_pairing`.
- [ ] **Step 2: Implement; add** `ROUTES`/`ROUTE_TESTS` lines for both routes. **Step 3: Gate; commit** `feat(tunnel): pair a phone through the relay`.

### Task G5.4: Gateway sessions and the test phone client

**Files:**
- Create: `crates/jian-server/src/tunnel/session.rs`, `crates/jian-testkit/src/phone.rs`
- Modify: `crates/jian-server/src/{tunnel.rs,relay/link.rs}`, `crates/jian-testkit/src/lib.rs`
- Test: `crates/jian-server/tests/gateway/tunnel_session.rs`

**Interfaces:**
- Consumes: G5.1 `SessionResponder`, `frame`.
- Produces: per stream, the gateway runs IK with `is_known = device_key_known`; each decrypted `Request` frame goes through the same axum `Router` in process with the `Authorization: Bearer jd_…` the phone sends, so `Principal` authenticates it exactly as today; a request on `/v1/ws` becomes a bidirectional `Stream` bridged to `client_ws`; `PhoneClient` in the testkit: `pair(relay_url, offer) -> PhoneClient`, `get/post(path, body) -> Response`, `subscribe(topic) -> impl Stream`, `reconnect()`.

- [ ] **Step 1: Write failing tests:** `a_paired_phone_reads_me_through_the_tunnel`, `a_revoked_phone_fails_the_handshake_at_the_gateway`, `a_phone_with_an_unknown_key_fails_the_handshake`, `the_client_socket_streams_events_over_the_tunnel`, `an_oversized_request_frame_closes_the_stream`.
- [ ] **Step 2: Implement; Step 3: Gate; commit** `feat(tunnel): encrypted sessions and the client protocol`.

### Task G5.5: End to end and isolation

**Files:**
- Create: `crates/jian-server/tests/gateway/tunnel_e2e.rs`
- Modify: `crates/jian-testkit/src/relay.rs` (expose a tap of the bytes the relay saw)

- [ ] **Step 1: Write the tests** (they should pass; failures are bugs in G5.1–G5.4 to fix there): `the_relay_never_sees_the_token_or_any_plaintext` (assert the tapped bytes contain neither the `jd_` token, the pairing secret, nor a request path), `two_gateway_instances_of_one_deployment_serve_any_of_its_phones`, `phone_of_tenant_a_never_reaches_tenant_b_through_a_shared_relay_key` (`TwoTenants`), `a_revoked_phone_cannot_reconnect_after_the_gateway_restarts`.
- [ ] **Step 2: Full gate** on the workspace (`cargo nextest run --locked --workspace`, three clippy runs, fmt, check, `make protocol-check`); **commit** `test(tunnel): end to end with the real relay`.

---

## Controller rulings on the drafter's open points

1. **One relay socket.** It is `/v1/link` from G3.1 on, carrying an events-only stream until G5 adds tunnels. The spec text that says `/v1/events` is corrected to `/v1/link`.
2. **Item threads and reviews.** They stay in the store. Their routes become generic: `/v1/plugins/{plugin}/threads` and `/v1/plugins/{plugin}/reviews`. `/v1/github/threads`, `/v1/linear/threads` and `/v1/github/reviews` go.
3. **The git tool on a machine.** `Plugin::machine_command` plus one generic runner in the server is accepted, so a plugin never touches a machine directly.
4. **Webhook jobs keep the raw delivery.** A `plugin.webhook` job carries the delivery as it came in, so `Plugin::handle` runs unchanged. The body is capped at 5 MiB, which is the providers' own ceiling. The job row is deleted, or the body is cleared, once the job finishes, so raw bodies don't pile up in `platform.jobs`.
5. **The relay's tables.** The relay has its own `relay` schema and its own migration set in `crates/jian-relay/migrations/`, numbered from 0001. It never shares platform migrations.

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

## Owner change (2026-12-02): build the real relay first, no fake relay

**G3.2 (`FakeRelay`) and G4.6 (swap the fake for the real one) are dropped.**

**New order:**
1. G3.1 (contract)
2. G4.1 (relay scaffold and store)
3. G4.2, G4.3 and G4.4 in parallel (connect and refresh, GitHub-style installation tokens generalized, webhooks and outbox)
4. G4.5 (`/v1/link`)
5. G3.3 (the gateway's relay client and link), tested against the real `jian-relay` running in-process
6. G3.4, G3.5 and G3.6 in parallel
7. G3.7 and G4.7 (binary and sweep)

**Testing.** Gateway↔relay tests live in `bins/jian-server/tests`, the composition root. Only the external providers' HTTP APIs are simulated, through scripted fake endpoints in `jian-testkit`, because tests can't call the real GitHub, Linear or Slack.
