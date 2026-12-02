# Gateway: provider boundaries, domain layout and the OAuth relay — design

Date: 2026-12-02. Repo: the Jian monorepo (`crates/`, `bins/`, `packages/protocol`; v1 apps such as `apps/web` are out of scope). Branch: `feat/cloud-control-plane` (worktree `.worktrees/cloud-control-plane`). The relay is a separate service in this same repo (G4). jian-cloud later only manages relay keys.

## Why

`jian-server` has no layout rule. It is 90 flat files and 22k lines. Prefixed files (`artifact_*`, `github_*`, `channel_*`, `project_*`) should be folders. Provider code is split between the server and its crates: GitHub is in 7 server files plus `jian-plugin-github`, and Linear is in `linear.rs`, `linear_webhook.rs`, `plugins/linear.rs` plus its crate. Slack channel OAuth and Events API live in `slack.rs`, not in `jian-channel-slack`. `jian-store` has the same flat-prefix problem, and `jian-runtime` has it in part.

Separately, the GitHub and Linear plugins were built for "each tenant brings its own app". With GitHub this is a per-tenant App made by the manifest flow. With Linear it is a per-tenant OAuth app with a client secret. The owner wants official integrations instead: one Jian-owned app per provider, reached through a Jian OAuth relay, for both the Cloud and self-hosted. The owner wants all of this settled in the gateway now, before returning to jian-cloud, so the work doesn't ping-pong between repos.

## Decisions (the owner's)

- **Relay only, for every integration that is better with a Jian-owned authenticated app.** GitHub (App), Linear (OAuth app) and Slack (OAuth) go through the relay. The bring-your-own-app mode is removed: the GitHub manifest flow, the per-tenant Linear app registration, and the Slack secrets in the gateway env.
- **Direct for the rest.** Providers that gain nothing from a Jian app (Higgsfield, ElevenLabs, …) connect directly, through the existing MCP connector's OAuth 2.1 (discovery, DCR, PKCE) or with an API key. There is no relay for them.
- **Slack is two distinct integrations that must never be confused:**
  - **Slack channel.** The agent is a bot in a Slack workspace and people converse with it. It uses a bot token and lives with WhatsApp, Telegram and Discord under channels.
  - **Slack plugin.** It acts with the person's own Slack account, reading and sending messages as them, with a user token. It is a plugin. It is out of scope to build now, but names, ids and registries must leave it room. The channel's id is `slack` under channels, and the plugin will be `slack` under plugins. They are never one object.
- **Gateway first.** jian-cloud stays broken against these crates until its own tasks (R1, then the relay service) run.

## Goals

- `jian-server` knows no provider. Plugins (GitHub, Linear, MCP, later Slack plugin) live in `crates/plugins/*`. Channels (Slack, Telegram, WhatsApp, Discord) live in `crates/channels/*`. Each one declares its own HTTP routes, webhooks and connect flow, and the server mounts them generically.
- Domain folders with per-domain routers in `jian-server`, and domain folders in `jian-store` and `jian-runtime`. No behaviour change, and modules near 400 lines.
- GitHub and Linear work end to end in relay mode, including webhooks, against a fake relay in tests. The Slack channel does the same for install and events.

## Non-goals

- The Slack plugin.
- New providers.
- The desktop app's connect UI beyond what the protocol change forces. That belongs to Part D.

## Anti-goals

- A relay that stores tokens. It must be stateless about tokens and keep only bindings.
- A private key or client secret anywhere in a gateway, self-hosted or Cloud.
- Two code paths per provider.
- A reorganization that changes behaviour, or that weakens the isolation guards: `ROUTES` / `ROUTE_TESTS`, `JOB_KINDS`, `TwoTenants` and the exhaustive protocol matches.

## G1: provider boundaries

**Plugins.** `jian-plugin-api` grows what is missing, and the dead `Plugin::routes()` / `webhook-routes` becomes the real mechanism:

- **Connect flow.** The plugin defines a `connect` start and finish. The server exposes them generically, owner-only, as `POST /v1/plugins/{plugin}/connect` and `POST /v1/plugins/{plugin}/connect/finish`. The plugin returns what the panel must open (an authorize or install URL) and later creates the connector account through `AccountContext`. This replaces `/v1/github/*` app and installation routes, `/v1/linear/accounts*` and their login routes, and the MCP login routes. The MCP connector keeps its own fields: URL, and transport.
- **Webhooks.** Plugin webhooks no longer arrive at per-provider public routes. In relay mode they arrive as relay events (G3). The plugin's `handle(ctx, webhook)` is unchanged.
- **Gateway-initiated actions.** `plugins/linear.rs` (set state, comment, look up an issue) and the GitHub git, review and item-thread helpers move into the plugin crates as plugin methods or tools. The server keeps only generic glue: `ServerHost` and the tool resolver, renamed from `plugins.rs` to what it is.

**Channels.** Same rule. `slack.rs` (install OAuth and Events API ingress) moves into `jian-channel-slack` behind the channel API. Telegram, WhatsApp and Discord keep their per-account webhooks, mounted generically.

## G2: domain layout

**`jian-server`.** The target is below. The survey in the session has the full mapping. `lib.rs` keeps the `mod` list, `pub use` and `AppState`, and each domain exposes `routes()` that the router merges. The `ROUTES` table stays hand-kept, next to the router.

```
http/ (auth guard rate public_url panel listener)  agents/  threads/  runs/ (run_job split, wake_job/, compact_job)
schedules/  artifacts/ (office split)  projects/  skills/  people/  channels/  connectors/ (accounts, mcp_servers, tools)
machines/ (hub worker_ws exec slots/)  llm/ (access providers account_models codex_login)  events/ (bus client_ws/)  jobs/
```

**`jian-store`.** `artifact_*`, `legacy_*`, `project_*`, `people_*`, `memory_*`, `agent_*`, `jobs_*` and `tool_*` become folders. Split `messages` (796 lines), `agent_events` (726), `schedules`, `runs`, `connectors` and `skills`. `github_*` leaves the store if G1 makes it plugin-owned config. Otherwise it becomes a folder.

**`jian-runtime`.** The `*_tools.rs` files go into `tools/`. Split `run` (783 lines), `in_run` (714) and `artifact_tools` (600).

**`jian-protocol`.** Group by domain only where it mirrors the folders above. This is low priority.

**Order.** G1 first, so provider code is not moved twice. Then G2, one crate per task, in the order store, runtime, server, protocol. Every task is a pure move or split, with `cargo check` on every edition and the full nextest.

## G3: the relay contract

**Gateway configuration.**
- `JIAN_RELAY_URL` and `JIAN_RELAY_KEY` (self-hosted). The key is issued by the owner's Jian account in jian-cloud later; for tests, by the fake.
- The Cloud gateway uses the same two settings with an internal key.
- Without them, relay-mode connectors report "relay not configured" and are otherwise inert.

**OAuth (Linear, Slack channel).**
1. The gateway calls `POST {relay}/v1/connect/{provider}/start` with `{tenant, account_ref, code_challenge, return_to}`.
   - `return_to` is the panel URL the browser comes back to.
   - The relay answers with the provider authorize URL, carrying a relay-signed `state` bound to (gateway key, tenant, account_ref, challenge).
2. The provider redirects to the relay's fixed callback. The relay checks `state`, keeps the code for at most 2 minutes under a one-time `handle`, and redirects the browser to `return_to?handle=…`.
3. The gateway calls `POST {relay}/v1/connect/{provider}/exchange` with `{handle, code_verifier}`. The relay checks PKCE, exchanges the code with Jian's secret, records the binding (provider external id → gateway key and tenant), and returns the tokens plus external ids. The external ids are the Linear `organizationId`, or the Slack `team_id` and `bot_user_id`.
4. Refresh: `POST {relay}/v1/token/{provider}/refresh` with `{refresh_token}` returns a new pair.
   - The gateway keeps doing this under `update_secret`, because Linear rotates refresh tokens.

**GitHub App.**
- Install: `POST {relay}/v1/connect/github/start` returns the Jian App's install URL with a signed `state`. GitHub's `setup_url` points at the relay, which binds `installation_id` and redirects to `return_to?handle=…`.
- The gateway calls `/exchange` and gets `{installation_id, account_login}`. It stores no key.
- Installation tokens: `POST {relay}/v1/token/github/installation` with `{installation_id}` returns `{token, expires_at}`.
  - The relay signs the JWT with the App key and refuses installations not bound to the caller.
  - `token.rs::bearer` keeps its cache and renew-under-lock. Only `mint` changes.

**Events (all relay providers).**
- Each provider app has one webhook URL, at the relay. The relay verifies the signature with Jian's secret and maps the payload's external id to its binding: GitHub `installation.id`, Linear `organizationId`, Slack `team_id` (with `api_app_id`).
- The gateway keeps one outbound WebSocket to `{relay}/v1/link`, authenticated with the relay key. This works behind NAT, and the Cloud gateway uses it too, so there is one path.
- Events are delivered as `{id, provider, tenant, headers, body}` with at-least-once semantics.
- The gateway acks after it queues the job, keyed by the provider delivery id, as today: `X-GitHub-Delivery`, `Linear-Delivery`, Slack `event_id`. That makes redelivery idempotent.
- The relay keeps unacked events for 24 h.

**Removing an integration.**
- The gateway calls `POST {relay}/v1/connect/{provider}/unbind` with the external id.
- For GitHub, the relay may also tell the gateway, as an event, that the installation was removed on GitHub's side.

**Test relay.** Until G4 lands, a `jian-testkit` fake implements this contract in-process: it signs, exchanges against a scripted provider, issues tokens and pushes events. It drives the gateway tests for GitHub, Linear and the Slack channel end to end.

## What is removed

- The GitHub manifest flow: `manifest_form`, `create`, `set_up_webhook`, and the per-tenant App account.
- The private key and webhook secret copied into installation secrets.
- The per-tenant webhook routes `/v1/public/github/webhook/{tenant}` and `/v1/public/linear/webhook/{tenant}`.
- Linear `Credentials.client_id/client_secret` and the `POST /v1/linear/accounts` registration.
- `JIAN_SLACK_CLIENT_SECRET`, `JIAN_SLACK_SIGNING_SECRET` and the related flags. Socket Mode and the gateway Events API go too: Slack events come from the relay.
- Every doc, protocol type, generated TS file and test that only served those things.


## G4: the relay service (the owner's decisions: separate process, Jian repo, end to end for phones)

**Where it lives.** It is a separate process: `crates/jian-relay` (the library) and `bins/jian-relay` (the binary, axum like `jian-server`), in the Jian repo. The contract types live in `jian-protocol` (`relay` module), shared by the gateway and the relay, with TS generated as usual. jian-cloud does not host the relay. Later it only manages relay keys (issued per Jian account for self-hosted, plus one internal key per Cloud deployment), lists bindings and revokes them. It does that through `jian-relay`'s public store API over the same Postgres, the way it uses `jian-store` today. The relay's tables are its own: keys (hashed), bindings, pending connect handles, the event outbox, and phone routes. The relay holds Jian's app secrets (GitHub App key, Linear and Slack client secrets, webhook secrets) in its env and nothing else does.

Why separate: Laravel for Rust's only WebSocket support is Reverb. Reverb speaks the Pusher protocol for browser broadcast, is local-dev only, and has no per-event ack or redelivery. The relay also holds the most sensitive secrets, so it is isolated from the panel and billing. Its load (long-lived sockets, webhook bursts, phone traffic) scales on its own.

**Transport.**
- Request and response calls (connect start/exchange, refresh, GitHub installation tokens, unbind) are HTTPS + JSON.
- Everything long-lived rides one outbound WebSocket per gateway instance, `{relay}/v1/link`, authenticated with the relay key. It is multiplexed into streams: relay events (G3) and phone tunnels (below).
- No gRPC. The repo already speaks WebSocket + JSON with `jian-protocol` types (see `worker_ws`). gRPC would add protobuf and HTTP/2 end to end, which corporate proxies and CDNs break, for no gain at this volume.

**Delivery inside the relay.**
- A webhook is verified, then written to the outbox with one row per bound tenant, and a Postgres `NOTIFY` fires.
- The relay instance that holds a socket of that key claims rows with `FOR UPDATE SKIP LOCKED`, sends them, and waits for the ack.
- Rows not acked in 60 s return to the queue, and are kept for 24 h.
- This works with several relay instances and several gateway instances, and needs no Redis.

**Domain.** `relay.usejian.app` hosts the OAuth callbacks, the provider webhook URLs, `/v1/link` and the phone endpoint.

## G5: the phone tunnel (the owner's decisions: phones always go through the relay; end to end)

The mobile app talks to one fixed host, the relay, for both Cloud and self-hosted gateways. The owner will not make it connect to arbitrary DNS names.

**Pairing.**
- The desktop app or web panel (owner, session or phone) asks its gateway to pair a phone.
- The gateway shows a QR code holding three things: its relay route id (relay key id + tenant), its static Noise public key, and a one-time pairing secret valid for 5 minutes.
- The phone scans it, opens the tunnel to that route through the relay, and runs a Noise handshake against the gateway's static key, binding the pairing secret.
- Inside the channel, the phone sends its own static public key. It receives its `jd_` token and the gateway's key, stored for later.
- The relay only learns that this route exists. It never sees the token or the keys' secrets.

**Sessions.**
- The phone connects to `{relay}/v1/phone/{route}`. The relay splices that connection to a new stream on the gateway's `/v1/link` socket.
- Phone and gateway run a Noise IK handshake with both static keys. Over the encrypted channel the phone runs the normal client protocol: the HTTP API as framed requests, and the client WebSocket as a stream.
- The gateway still authenticates `jd_` as it does today.
- The relay sees only ciphertext, sizes and timing. It never holds tenant data.

**Revoking a phone** removes its token and its static key on the gateway. A revoked phone's handshake fails at the gateway.

**Gateway instances.** A Cloud deployment with several instances: any instance holding a link socket can serve any of its tenants' phones, because state is in Postgres.

**Library choice is the builder's.** It must be a maintained Noise implementation (for example `snow`), used with the `Noise_IK_25519_ChaChaPoly_BLAKE2s` pattern for sessions and `XX` for pairing, or an equivalent the builder justifies.

**Out of scope here.** The mobile app itself. The desktop and panel QR screen belongs to Part D. This branch delivers the gateway endpoints, the relay splice and a test phone client.

## Phases and order

G1 (boundaries) → G2 (domain layout, one crate per task) → G3 (gateway relay mode against the relay) → G4 (the relay service; it can start in parallel with G3 once the `jian-protocol` contract is in) → G5 (phone tunnel). The in-process relay used by the gateway tests in G3 is the real `jian-relay` with scripted providers, not a separate fake, once G4 exists. Until then, a minimal fake in the testkit.

## Builder-check answers (my calls unless marked)

1. **One external id, several tenants.** The owner's answer is below.
2. **Events and acks.**
   - Every gateway instance opens its own `/v1/link` socket with the deployment's relay key. The Cloud uses one key per deployment, not one per tenant.
   - The relay delivers each event to exactly one connected socket of that key and load-balances between them.
   - The ack is by the relay event `id`. The job idempotency by provider delivery id stays as the backstop.
   - Unacked events are redelivered on any socket of the key after a reconnect or a 60 s timeout, and kept for 24 h.
3. **Existing data.** There is none in production, because nobody uses Jian yet. Per-tenant Apps, Linear apps and env Slack installs are dropped outright. No data migration and no re-bind path.
4. **Refresh.**
   - The gateway sends `refresh_token` each time and persists the rotated pair inside `update_secret`.
   - If the relay call fails, the stored pair is kept and the next call retries.
   - If the provider says the refresh token is invalid, the account goes to "needs reconnect". There is no relay-side recovery.
   - Slack bot tokens are assumed not to rotate: token rotation stays off on Jian's Slack app.
5. **Editions.**
   - The relay client compiles in the `self-hosted` and `cloud` editions. `local` is going away in Part D.
   - The settings are read lazily. A missing relay makes relay-mode connectors inert and does not stop the boot.
   - `slack-events-api` and Socket Mode are deleted.
6. **Connect state.**
   - `start` mints the `account_ref`. The pending connect, with its verifier and `return_to`, lives in the tenant's store with a 10-minute TTL, as Slack's state does today. Nothing is held in memory, so it works across instances.
   - `finish` is owner-only and needs `handle` plus `account_ref`.
   - `return_to` must sit under the gateway's own `public_url` or panel origin. The gateway checks this, and the relay checks it again against the origin registered for the key.
7. **GitHub lifecycle.** Suspend marks the account inert, unsuspend revives it, and uninstall deletes it. All three arrive as relay events.
8. **Trust.** The relay key and the TLS WebSocket are the trust boundary. The gateway still drops any event whose `tenant` is not one of its own.
9. **Slack features.**
   - The relay answers `url_verification` and Slack's 3-second ack itself.
   - Interactive payloads and slash commands pass through as events.
   - Outbound Web API calls stay direct from the gateway, with the stored bot token.

**Owner's answer to Q1: several tenants per organization.**
- The relay keeps N bindings per external id and delivers one copy of each event per bound tenant. Each copy is its own event `id`, and the gateway idempotency key includes the account.
- **Binding requires proof of access** through the person's own OAuth during connect:
  - Linear: the person's login to that organization.
  - Slack: the install or authorize done by that person in that workspace.
  - GitHub: user-to-server authorization at install, then `GET /user/installations` must list the installation.
- `/exchange` never binds an external id that the person did not prove.
- **Slack:** a shared bot reacts per tenant only in the conversations that tenant's channel account is set up for, as the hub does today.

## Left to the builder

- Exact Rust names, error variants, and the module splits inside each domain.
- Whether `github_*` store code survives at all after G1.
- The WebSocket framing details, within the at-least-once and ack-by-delivery-id contract above.
- How the desktop panel opens the authorize URL. A plain browser open is fine for now; Part D redoes connect UX.
