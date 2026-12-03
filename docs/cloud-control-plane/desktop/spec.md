# Part D: the desktop app becomes a Cloud client — design

Status: draft, waiting for Lucas's approval

Date: 2026-12-02. Issue: LUC-142 (Part D). Repo: the Jian monorepo, branch `core-rust`. The app is
`apps/jian` (React panel) and its Tauri host `apps/jian/src-tauri` (package `jian-app`). Binary
names follow LUC-157: `bins/jian-server` (package `jian-server-bin`, binary `jian-server`, formerly
`bins/jian`) and `bins/jian-remote` (package `jian-remote-bin`, formerly `jian-remote-cli`). Line
numbers under `bins/jian-server/` were taken at `b49c921d`, just before that rename.

Related: `docs/cloud-control-plane/spec.md` (gateway boundaries and relay, G1–G5),
`docs/cloud-control-plane/rulings.md` (wins over the plans), `docs/cloud-control-plane/jian-cloud/`
(the Cloud app, task B11 is `/connect`), and the code of jian-cloud `main` at `8e2772e`.

## Why

Today the desktop app is a whole gateway. `apps/jian/src-tauri/src/gateway.rs` starts a thread,
"jian-local-gateway", that runs `jian_server_bin::desktop::run_desktop_gateway` (`bins/jian-server/src/desktop.rs:450`)
with an embedded PostgreSQL in the user's data folder, its own `master.key`, its own owner token,
and an HTTP server on `127.0.0.1:4410`. The panel talks to it without any token, because the
`local` edition makes a loopback caller the owner (`crates/jian-server/src/http/auth.rs:152`).

That model no longer fits. The Cloud (jian-cloud) runs one gateway per tenant, the phone reaches a
gateway through the relay (G5), and integrations connect through the relay (G3). A gateway on the
laptop stops when the lid closes, is a second place for memories and conversations, and keeps a
whole edition (`local`) alive in `jian-server` only for itself. The owner decided to remove it.

## Decisions (the owner's, 2 Dec 2026)

Verbatim from LUC-142:

- The desktop app (`apps/jian`) NO LONGER embeds a gateway. The owner wants to "remove the local
  gateway completely".
- Login is required: the login opens jian-cloud's `/connect` (PKCE) and receives a `js_` session of
  the tenant. Without a session, the app goes back to the Welcome.
- Own server: a discreet "Use your own server" link on the login, which asks for the gateway URL and
  the `JIAN_API_TOKEN`, as in v1.
- The computer becomes a machine of the tenant: Jian Remote is embedded as a library
  (`jian-remote`, `jian-computer-use`), and the permissions on the Mac are Jian.app's. Screen
  control needs the best performance possible, even if with WebRTC.
- New screens: pair the phone (the QR of G5.3), connect official integrations (the generic connect
  through the relay) and the devices and machines.
- The `local` edition GOES, along with what only existed for the embedded gateway.
- There is no spec or plan yet: the first step is to write both and pass them through Lucas's
  approval.

## Goals

- The app holds no gateway, no database and no agent data. It is a window on one remote gateway:
  the tenant's gateway on the Cloud, or a self-hosted `jian-server`.
- Two ways in, nothing else: Cloud login (PKCE against jian-cloud, a `js_` session) or own server
  (URL plus the owner token, `JIAN_API_TOKEN`). Without a valid credential the app shows Welcome.
- The credential lives in the OS keychain, read and written only by the Rust host. It is never in
  a plain file, `localStorage` or the bundle.
- The computer the app runs on is a machine of the tenant, through Jian Remote embedded in the app,
  with the macOS permissions (Screen Recording, Accessibility) granted to Jian.app.
- An agent on the remote gateway can use this computer's screen, as the local `computer` tool does
  today.
- `jian-server` has no `local` edition left: one edition fewer to build, test and reason about.

## Non-goals

- No offline mode with local agents. Without the network the app cannot do anything useful.
- No WebRTC or live screen video in this part (see "Screen control performance"): the agent reads
  discrete screenshots; a live human view is a separate feature.
- No account picker or multi-tenant switch in the app: jian-cloud is single-user (addendum C1–C3)
  and its `/connect` has no picker.
- No refresh tokens: jian-cloud issues a 30-day session and no refresh (see "Login").
- No change to jian-cloud in this part. Where the app needs something jian-cloud does not do, this
  document says so and leaves it to a jian-cloud task.
- No relay or tunnel work: G3.3 (gateway relay client) and G5.x (phone tunnel and pairing) are
  their own tasks. Part D only adds the screens that use them.

## Architecture

```text
Jian.app (Tauri host, package jian-app)
├── panel (React, apps/jian/src)  ── HTTPS + WSS, Bearer js_ or owner token ──▶  gateway (Cloud tenant or own jian-server)
├── session store (Rust)          ── OS keychain: gateway URL + credential
├── login (Rust)                  ── PKCE ──▶ jian-cloud /connect, /api/connect/token
├── machine (jian-remote lib)     ── WSS /v1/machines/connect, Bearer jrm_ ──▶ same gateway
│   └── computer helper           ── this same executable, run as a helper (computer::helps)
└── tray, notices, window         ── fed by the panel's WS events, not by an in-process gateway
```

The gateway is the only place with state. The app holds two secrets, both in the keychain: the
panel credential (a `js_` session or the owner token) and the machine token (`jrm_`) of this
computer.

### How the panel finds and calls the gateway today

- The base URL: `LOCAL_GATEWAY_URL = 'http://127.0.0.1:4410'`
  (`apps/jian/src/hooks/useGatewayConnection.ts:12`). `appStore` persists `lastConnectedGatewayUrl`,
  and `components/Welcome.tsx` already exists.
- No token. HTTP goes through three `fetch` sites: `request` in `platform/gatewayApi.ts:56`,
  `threadsApi.ts:156` and `artifactsApi.ts:94`. The WebSocket opens in `gatewaySocket.ts:39` and
  `:116`. `ArtifactFrame` loads `/v1/artifact-frame.html` in an iframe.
- The gateway reads a token only from the `Authorization` header (`bearer()`,
  `crates/jian-server/src/http/auth.rs:115`), and the `/v1/ws` upgrade (`events::client_ws`) needs
  a `Principal` from that header. A browser WebSocket cannot set headers, so today the panel's
  socket works only because loopback is the owner in the `local` edition
  (`crates/jian-server/src/http/auth.rs:152`).

### What changes

- **HTTP:** one place adds `Authorization: Bearer <credential>` to every request: `request` in
  `gatewayApi.ts`, and `threadsApi.ts`/`artifactsApi.ts` move onto it. The Rust host hands the
  credential to the panel through a Tauri command (`session_current`); the panel keeps it in
  memory only.
- **WebSocket:** the gateway accepts the token in the `Sec-WebSocket-Protocol` header, as the
  subprotocol pair `jian.v1, jian.token.<token>`, and answers `jian.v1`. This is a gateway change
  in `crates/jian-server/src/http/auth.rs`: the extractor falls back to that header only on the
  `/v1/ws` upgrade. A query-string token is rejected as the alternative because URLs end up in
  proxy logs. The Jian Remote worker keeps its header (it is Rust, not a browser).
- **Artifact frame:** nothing to do. `GET /v1/artifact-frame.html` takes no token in any edition
  (`crates/jian-server/src/http/route_table.rs:88`).
- **CORS:** `desktop_origins()` (`crates/jian-server/src/http/router.rs:88`: `tauri://localhost`,
  `http(s)://tauri.localhost`, `http://127.0.0.1:5173`, `http://localhost:5173`) is allowed in
  every edition, so a Cloud gateway already accepts the packaged app. Trap: the Tauri dev origin
  `http://127.0.0.1:4420` (`tauri.conf.json` `devUrl`) is not on the list; the plan adds it.
- **CSP:** `tauri.conf.json` `connect-src` already has `http: https:`; it gains `ws: wss:` and
  loses the `127.0.0.1:4410` entries.

### `js_` session vs `JIAN_API_TOKEN`

| | Cloud login | Own server |
|---|---|---|
| Credential | `js_` session from `/api/connect/token` | the gateway's owner token (`JIAN_API_TOKEN`, or the `owner.token` file it generated) |
| Principal on the gateway | `TokenKind::Session` | `TokenKind::Owner` |
| Gateway URL | `gatewayUrl` of the token response | typed by the person |
| Lifetime | 30 days, no refresh (`SESSION_TTL`, jian-cloud) | until the owner changes it |
| On `401` | delete the keychain entry, back to Welcome | the same |

Both are owner principals (`is_owner` is `TokenKind::Owner | Session | Device`,
`crates/jian-server/src/http/auth.rs:53`), so the panel needs no branch on which one it holds.
The v2 gateway still has `JIAN_API_TOKEN`: `bins/jian-server/src/owner_token.rs` takes it when set (at
least 32 characters) and otherwise writes `owner.token` in the data folder.

### Where the credential is kept

In the OS keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux), through
the `keyring` crate in the Tauri host, under the service `app.usejian.desktop` (the bundle
identifier). One entry holds `{ kind: "cloud" | "own", gateway_url, token, expires_at? }`; a
second holds the machine token. Never a file in the app data folder, never `localStorage`: the
panel's `appStore` keeps only the non-secret `lastConnectedGatewayUrl`. On Linux without a Secret
Service the app does not remember the credential and asks again on each start, rather than fall
back to a plain file.

## Login (PKCE against jian-cloud)

What jian-cloud does today (`main` at `8e2772e`; `src/actions/connections.rs`,
`src/http/handlers/{connections,connect_tokens}.rs`, `src/routes/{web,api}.rs`):

- `GET /connect` needs a signed-in user and shows a consent page with no workspace picker,
  `x-frame-options: DENY`. Query: `redirect_uri`, `state` (1 to 512 chars), `code_challenge`
  (43 base64url chars), `code_challenge_method=S256`.
- `redirect_uri` is accepted when it is exactly `jian://connect`, or
  `http://127.0.0.1:<port>/<path>` / `http://localhost:<port>/<path>` with a port other than 0, no
  IPv6, no userinfo, no fragment, no `code` or `state` already in the query, at most 2048 chars.
- `POST /connect` (throttled 60/min) calls `tenants::ensure(user)`, stores a 32-byte code for 2
  minutes in the cache under its hash, and redirects to `redirect_uri?code=…&state=…`. There is no
  redirect on refusal: a person who closes the tab sends nothing back.
- `POST /api/connect/token` takes JSON `{ code, code_verifier (43–128), redirect_uri }`
  (throttled 10/min, `Cache-Control: no-store`), spends the code once (`cache::add` of a "used"
  mark), checks the user is still active and still owns the tenant, starts a session with
  `SESSION_TTL` = 30 days, and answers `{ token, expiresAt, gatewayUrl }`. Every failure is
  `400 { error: "invalid_grant" | "invalid_request" }`. There is no refresh.
- `gatewayUrl` comes from `JIAN_GATEWAY_URL` in jian-cloud's environment.

Where the code and the plan differ, the code wins: `docs/cloud-control-plane/jian-cloud/plan.md`
§ Task B11 has a workspace picker and a `workspace` field in the token response. The code has
neither, because the single-user addendum (C1–C3) left one tenant per user.

### The app's flow

1. The person clicks "Sign in" on Welcome. The Rust host makes a 32-byte random verifier
   (base64url, 43 chars), its S256 challenge, and a 32-byte random `state`.
2. The host listens on `127.0.0.1:0` (an ephemeral port) for one request on `/callback`, and opens
   `<cloud>/connect?redirect_uri=http://127.0.0.1:<port>/callback&state=…&code_challenge=…&code_challenge_method=S256`
   in the default browser (`tauri-plugin-opener`, already a dependency).
3. The callback compares `state` in constant time, answers a small "You can close this tab" page,
   and closes the listener. A wrong `state` or no callback within 10 minutes ends the attempt and
   the app shows Welcome again.
4. The host posts `{ code, code_verifier, redirect_uri }` to `<cloud>/api/connect/token`, writes
   `{ kind: "cloud", gateway_url, token, expires_at }` to the keychain, and tells the panel to
   load (`session_changed` event).

Loopback, not `jian://connect`: both are accepted by B11, but loopback needs no URL scheme
registration per OS, no `tauri-plugin-deep-link`, and no single-instance hand-off of the URL; and
no other app can claim the redirect, which a custom scheme allows on some systems. `jian://` stays
accepted by jian-cloud for a later client that cannot listen (the phone).

`<cloud>` is a build-time constant of the app (`JIAN_CLOUD_URL` when the app is built, the
production URL otherwise), never typed by the person.

### Expiry and sign-out

- Any `401` from the gateway (HTTP or the WS close) deletes the panel credential from the keychain
  and shows Welcome. With a 30-day session and no refresh, the person signs in again about once a
  month; the app shows nothing special before that.
- "Sign out" deletes both keychain entries, revokes this computer's machine (`RevokeMachine`,
  see below) while the credential still works, and shows Welcome.

## Own server

A discreet link "Use your own server" under the sign-in button opens a form with two fields: the
gateway URL and the token. The token is the gateway's owner token, the value of `JIAN_API_TOKEN`
or of `owner.token` in its data folder (`bins/jian-server/src/owner_token.rs`). The host checks it with
`GET /v1/me` (an owner answer is required; a machine token is refused), then stores
`{ kind: "own", gateway_url, token }` in the keychain. The URL must be `https://`, or `http://`
only for a loopback or private address, so a token is never sent in clear over the internet.

From there on the app behaves exactly as with the Cloud: same panel, same machine registration,
same `401` handling. The screens that need the relay (phone pairing, official integrations) depend
on what that gateway can do (see "Dependencies on unfinished work").

## Jian Remote embedded: this computer as a machine of the tenant

Today Jian Remote is a separate program: `bins/jian-remote` (package `jian-remote-bin` after
LUC-157; `args`, `commands`, `config`, `lock`, `logs`, `output`, `paths`, `run`, `service`,
`status`), installed with `jian-remote install --gateway URL --token-prompt`
(`apps/jian/src/lib/machines.ts:50`), run as a launchd/systemd/Windows service, and updating
itself. The work is in the library `crates/jian-remote` (worker loop, shell, files, forwards,
computer, update, `transport::WsTransport`), and the screen in `crates/jian-computer-use`.

In the app:

- **Library, not program.** The Tauri host depends on `jian-remote` and starts
  `jian_remote::worker::Worker::new(Box::new(WsTransport::new(gateway_url, machine_token)?), WorkerConfig { .. })`
  on its own tokio runtime, as `bins/jian-remote/src/run.rs` does. Nothing of `bins/jian-remote`
  moves: the service install, the lock, the CLI and its status stay the standalone program's.
- **Helper.** `WorkerConfig.helper` is the app's own executable: the host already runs as the
  Computer Use helper when started that way (`computer::helps()` in
  `apps/jian/src-tauri/src/main.rs`), so the screen is driven by a process that is Jian.app.
- **No self-update.** `WorkerConfig.update` is `None`: the machine updates with the app. The
  worker must then not advertise `update` (today `jian_remote::system::capabilities()`,
  `crates/jian-remote/src/system.rs:155`, always lists `CAP_UPDATE`).
- **Registration.** After sign-in, if the keychain has no machine token for this gateway, the panel
  asks the gateway `IssueMachine { name: <hostname> }` over the client socket (an owner request;
  `crates/jian-protocol/src/client/request.rs:41`) and the host stores the `jrm_` token it
  answers. If the gateway refuses the stored token at the worker handshake, the host deletes it
  and registers again once. Sign-out sends `RevokeMachine`.
- **State and logs** of the worker go to the app's data folder, next to the window state, never
  the standalone program's paths, so both can run on one computer without sharing a lock.
- **Awake.** The standalone worker holds the Mac awake for its whole life
  (`jian_remote::computer::macos::hold_worker_awake()`, `bins/jian-remote/src/run.rs`). The app
  does the same while it runs, so a remote agent can always reach this computer; the tray's own
  `keepawake` while local agents work goes (see "Tray and notices").

### macOS permissions (TCC)

Screen Recording and Accessibility belong to the process that captures and clicks. With the helper
being the app's executable, both are granted to Jian.app (bundle id `app.usejian.desktop`),
exactly as the local `computer` tool works today: `apps/jian/src-tauri/src/computer.rs` already
asks with `jian_computer_use::person::{may_see, may_act, ask_to_see, ask_to_act, show_settings}`
and opens `Privacy_ScreenCapture` / `Privacy_Accessibility`. Two gaps:

- `apps/jian/src-tauri/Info.plist` has only the ATS keys. The plan checks, on a signed build, what
  the Screen Recording and Accessibility prompts show for Jian.app and adds a purpose string only
  if macOS reads one for them; nothing is added on guesswork.
- A permission is tied to the code signature. A development build signed ad hoc loses it on every
  rebuild; only signed builds keep it across updates. This is not new, but it now affects every
  remote agent using this computer.

Escape still interrupts an agent on the screen (`computer.rs`), now by stopping the worker's
computer session, not the gateway's.

### The missing gateway path for a remote screen

The gateway's `computer` tool (`crates/jian-server/src/machines/computer_tools.rs`) drives only the
screen of the computer the gateway runs on: the host hands it a `Computer` and it calls
`jian_remote::computer::run_computer_task` in-process, behind the `computer-use` feature, which
only the desktop edition turns on. The hub already routes `TaskSpec::Computer` to a machine with a
`computer-*` capability (`crates/jian-server/src/machines/hub.rs:305`) and the worker already runs
it (`crates/jian-remote/src/worker/tasks.rs:209`), but no tool sends one: `exec/hub_machine.rs`
sends only `Shell` and `Files`. Part D adds that path: the `computer` tool, on a gateway with the
`machines` capability, sends each action as a `TaskSpec::Computer` to the conversation's machine
(`machines/thread_machine.rs`) when that machine has a `computer-*` capability, and the in-process
path goes with the `computer-use` feature.

## Screen control performance

### How the screen travels today

- The model works in discrete steps: it asks for a screenshot, picks a coordinate, acts, and asks
  again ("Take a screenshot first, and again after what changes the screen",
  `computer_tools.rs`). There is no live video anywhere.
- A screenshot is a JPEG fitted under `DEFAULT_MAX_BYTES` = 280 000 bytes: tried at 1600 px wide,
  quality 42, then (1440, 38), then (1280, 34) (`crates/jian-computer-use/src/screenshot.rs:27-30`).
- On a remote machine the helper answers base64 to the worker, which puts it in
  `TaskResult.stdout` (`crates/jian-remote/src/computer/session.rs:314`,
  `computer/outcome.rs:88`), as JSON in a text frame on the worker socket. A result fits
  `RESULT_BUDGET_BYTES` = 480 000 and a frame `MAX_TEXT_FRAME_BYTES` = 1 MiB
  (`crates/jian-protocol/src/machine.rs:42-46`). Base64 adds a third: about 375 KB on the wire
  for a 280 KB shot.
- Each action is one task round trip: gateway → worker → helper → worker → gateway, then the
  image goes to the model provider.

### Options

| | Keep the per-action screenshot | WebRTC video |
|---|---|---|
| What the agent gets | the frame it asked for, at the moment it asked | a stream it does not read: the gateway would still cut one frame per step |
| Latency per step | capture + encode + one RTT to the gateway + the model call | the same model call; saves only the capture/upload part |
| Where the time goes | the model call (seconds) dominates; the upload of 375 KB is tens of ms on a normal link | unchanged |
| New parts | none | STUN/TURN (the Cloud has no TURN), a media stack in the worker and in the gateway, a signalling path, video decode on the server |
| Works through the existing socket and auth | yes | no, a second transport to secure |
| Useful for | the agent | a person watching live |

### Recommendation

Keep the per-action screenshot in Part D. WebRTC serves a live human view, not an agent that
reads one picture per step, and would add a TURN service, a media stack and a second
authenticated transport. The cheap wins, if the measurement asks for them:

1. Send the JPEG as a binary WebSocket frame instead of base64 in JSON (a third less on the wire,
   no encode/decode).
2. Let an action return its after-picture in the same task, so the model's "act, then
   screenshot" is one round trip, not two. `ComputerTask`
   (`crates/jian-protocol/src/machine/computer.rs:67`) has no such field today; it is added only
   if the measurement shows the second round trip matters.

What to measure, on a signed build against the Cloud gateway, per action: capture time, encode
time, bytes on the wire, worker↔gateway RTT, and the model call; for 50 steps of a real task. If
capture to gateway is under 20% of the step, WebRTC cannot pay for itself. The plan's task D9
records this, and the numbers go in the release note.

## New screens

- **Devices and machines.** `components/settings/MachinesPage.tsx` already lists machines and
  issues a token for `jian-remote install`. It gains: this computer, marked as such, with its
  permissions state (Screen Recording, Accessibility) and a button to open the system settings;
  and the paired phones. Phones need a list: the protocol has `IssueDevice`, `RotateDevice`,
  `RevokeDevice` (`crates/jian-protocol/src/client/request.rs:56-66`) but no `ListDevices`, and
  `crates/jian-store/src/devices.rs` has no list either, so Part D adds both.
- **Pair a phone.** A QR code of the G5.3 `PairingOffer { route, gateway_key, secret, expires_at }`
  from `POST /v1/phones/pairing`, refreshed when it expires (5 minutes, single use). The secret is
  only on screen, never logged or stored.
- **Official integrations.** A list of the plugins that connect through the relay (GitHub,
  Linear) with a "Connect" button that calls `POST /v1/plugins/{plugin}/connect`, opens
  `open_url` in the browser, and finishes with `…/connect/finish` when the relay sends the person
  back. The `return_to` is the panel: on the desktop that is a loopback callback like the login's,
  so `plugin_connect.rs` no longer needs its `cfg(feature = "local")` `desktop_origin` exception
  (`crates/jian-server/src/connectors/plugin_connect.rs:217-240`).
- **Welcome and sign-in.** `components/Welcome.tsx` becomes the signed-out screen: "Sign in" and
  the discreet "Use your own server" link.

## Tray and notices

`tray.rs` ("N agents are working", keep-awake) and `notices.rs` (system notifications when a run
ends while the window is hidden) read `jian_server_bin::desktop::WorkingWatch` and `EndedWatch`, channels of
the in-process gateway (`crates/jian-server/src/runs/working.rs`). They move to the client socket
the panel already holds: the panel forwards run started/ended events to the host through a Tauri
command, and the host keeps its tray and notification code. The window keeps hiding on close: with
no local agents it only keeps the machine worker and the notifications alive.

## Dependencies on unfinished work

| Piece | Needs | Until then |
|---|---|---|
| Pair a phone | G5.3 (`POST /v1/phones/pairing`), G5.1–G5.2 (tunnel), and a relay key on the gateway | hidden |
| Official integrations | G3.3 (gateway relay client), G1.2 generic connect routes, and a relay key | hidden |
| Sign in to the Cloud | jian-cloud B11 (done, `8e2772e`) and a deployed jian-cloud with `JIAN_GATEWAY_URL` | n/a |
| Remote `computer` | the hub path of D7, in this part | the agent has no `computer` tool on a remote gateway |

"Hidden" is decided at run time, not with a build flag: the panel asks the gateway what it can do
and shows a screen only when the gateway says so. `GET /health` answers `GatewayHealth { status,
database, mode }` (`crates/jian-protocol/src/health.rs:22`), where `mode` is `Local | Server` and
only tells the desktop edition apart. Part D replaces `mode` with two booleans: `relay` (a relay
key is configured and the link is up) and `phones` (the tunnel routes exist). An absent field
reads as `false`, so one build of the app works against an older self-hosted gateway, a newer
one, and the Cloud.

## Removal inventory

Measured on `core-rust` at `b49c921d` from the repository root, with
`--glob '!target' --glob '!*.lock' --glob '!docs/cloud-control-plane/**'` on every `rg`.
Paths under `bins/jian-server/` were `bins/jian-server/` at that commit (LUC-157 renamed them since).

### The `local` edition in `jian-server` and `bins/jian`

`rg -n 'feature = "local"' crates bins`: 27 hits in 12 files.

| File | Hits | What it is |
|---|---|---|
| `crates/jian-server/src/http/router.rs` | 8 | `local_origin_guard` (99–108) refusing any non-desktop `Origin`, and its wiring (8–17, 57) |
| `crates/jian-server/src/settings.rs` | 5 | `LocalOwnerToken` (14–34) and `Settings.local_owner_token` (44, 102) |
| `crates/jian-server/src/http/auth.rs` | 2 | a loopback caller with the local owner token is the owner (152, 177) |
| `crates/jian-server/src/http.rs` | 2 | `GatewayMode::Local` vs `Server` in `/health` (161, 165) |
| `crates/jian-server/src/connectors/plugin_connect.rs` | 2 | `desktop_origin` loopback `return_to` (217, 240) |
| `crates/jian-server/src/connectors/plugin_connect/tests.rs` | 1 | the test of that exception (36) |
| `crates/jian-server/src/lib.rs` | 1 | `pub use settings::LocalOwnerToken` (132) |
| `crates/jian-server/src/machines/exec.rs` | 1 | `in_front: cfg!(feature = "local")` (69) |
| `crates/jian-server/src/testing.rs` | 1 | test settings with a local owner token (140) |
| `crates/jian-server/tests/gateway/editions.rs` | 2 | the local edition's tests (5, 235; the file is 402 lines, the `tauri://localhost` origin cases at 130–338) |
| `crates/jian-server/tests/gateway/isolation.rs` | 1 | expected `mode` per edition (604) |
| `bins/jian-server/src/desktop.rs` | 1 | the local owner token in the desktop settings (482) |

`LocalOwnerToken` / `local_owner_token`: 10 hits in 5 files (`settings.rs` 6, `auth.rs`,
`lib.rs`, `testing.rs`, `bins/jian-server/src/desktop.rs` 1 each).

Cargo features:

- `crates/jian-server/Cargo.toml:37` `local = ["local-process", "computer-use"]`, and the comment
  above it naming three editions.
- `crates/jian-server/Cargo.toml:33` `computer-use = ["dep:jian-remote"]` ("the screen of the
  computer the gateway is on"): only the desktop edition turns it on.
- `bins/jian-server/Cargo.toml:12` `local = […]`, `:13` `computer-use = […]`, and the comment at `:9`
  ("The desktop app is `--no-default-features --features local`").

`cfg(feature = "computer-use")`: 22 hits in 6 files: `crates/jian-server/src/runs/run_job.rs` 9,
`settings.rs` 4 (3, 9, 80, 125), `lib.rs` 1 (116), `machines.rs` 1 (6, the `computer_tools`
module), `tests/computer.rs` 1 (the whole 251-line file), `bins/jian-server/src/desktop.rs` 6.
`crates/jian-server/src/machines/computer_tools.rs` (341 lines) is not deleted: it gains the hub
path in task D7, and its in-process half goes with the feature in task D6.

The desktop's in-process hooks: `crates/jian-server/src/runs/working.rs` (175 lines, `Working`,
`Ended`, `WorkingWatch`, `EndedWatch`, `Left`), re-exported at `crates/jian-server/src/lib.rs:129`
and fed from `runs/run_job.rs`, `runs/run_job/turn.rs`, `channels/hub/hold.rs` and `settings.rs`.
They go once the tray and notices read the client socket (task D4).

The health mode: `GatewayMode` in `crates/jian-protocol/src/health.rs`, generated to
`packages/protocol/src/generated/GatewayMode.ts`, read by `apps/jian/src/platform/gatewayApi.ts:89`
and passed as `mode` to `components/settings/McpPage.tsx`.

### The embedded gateway

- `bins/jian-server/src/desktop.rs` (514 lines): `run_desktop_gateway` (450–514) with the embedded
  Postgres at `default_data_dir()` (`DatabaseSource::Embedded`, port 0, 469), the `master.key`,
  the owner token, `127.0.0.1:4410` (493) and `BrowserFlags::with_own(webview)`; the `Computer`
  and `HelperCommand` re-exports (34, 200, 338, 422, 454, 485). The rest of the module is the
  server's own lifecycle, used by `bins/jian-server/src/main.rs` (`master_keys`, `default_data_dir`,
  `prepare`, `serve`, `close`, `init_observability`, `MAX_BLOCKING_THREADS`): it stays, and the
  module is renamed `lifecycle.rs`, since no desktop is left in it. The server binary keeps its
  own embedded Postgres (`bins/jian-server/src/main.rs:205`) for self-hosting.
- `bins/jian-server/src/lib.rs:3,9` ("shared by the `jian` command and the Tauri desktop host") and
  `bins/jian-server/src/main.rs:1,4`: doc comments.
- `apps/jian/src-tauri/src/gateway.rs` (73 lines): deleted.
- `apps/jian/src-tauri/src/browser.rs` (352 lines, the panel showing the agent's in-process
  WebKit page): deleted. A Cloud gateway browses with `jian-browser` on the server; there is no
  page in this process to show.
- `crates/jian-webview` (16 files): deleted. Its only users are
  `apps/jian/src-tauri/src/{gateway,browser}.rs` (`rg -l jian_webview` finds no other crate;
  `crates/jian-browser/src/lib.rs:13` only mentions it in a comment) and the workspace dependency
  `Cargo.toml:68`; the workspace `members` glob `crates/jian-*` needs no edit.
- `jian_server_bin::desktop` (was `jian::desktop`) in the app: 12 hits in 6 files (`gateway.rs` 3, `computer.rs` 3, `notices.rs`
  2, `main.rs` 2, `tray.rs` 1, `path.rs` 1). `path.rs` (160 lines, the person's shell `PATH`)
  stays, because the embedded worker runs the agents' commands; it takes the app's data folder
  instead of `jian_server_bin::desktop::default_data_dir()`.
- `127.0.0.1:4410` in the app: `apps/jian/src/hooks/useGatewayConnection.ts:12`
  (`LOCAL_GATEWAY_URL`), `apps/jian/src-tauri/tauri.conf.json:34` (CSP). Three stories use it as a
  sample URL (`ProviderStep`, `ProviderConnectDialog`, `MachineTokenDialog`); they keep working
  and may stay. The server's own default address (`bins/jian-server/src/main.rs:33`) stays.

### `jian-app` dependencies (`apps/jian/src-tauri/Cargo.toml`)

| Dependency | Fate |
|---|---|
| `jian` with `features = ["local"]` | removed: the app no longer links the gateway |
| `jian-webview` | removed with the crate |
| `keepawake` | removed: the worker holds the Mac awake through `jian-remote` |
| `jian-computer-use` | kept: the helper and the TCC prompts |
| `tauri` (tray-icon), `tauri-plugin-{autostart,opener,single-instance}`, `serde`, `tokio`, `tokio-util`, `tracing` | kept |
| `mac-usernotifications`, `objc2`, `notify-rust` | kept: notifications |
| added: `jian-remote`, `keyring`, `reqwest`, `sha2`, `base64`, `getrandom`, `url` | the worker, the keychain, the token exchange and PKCE; all but `keyring` are workspace dependencies already (`Cargo.toml:24,27,92,97,123`) |

### CI, Makefile, docs and skills

- `.github/workflows/rust.yml:139-143`: the "clippy, local" and "tests, local" steps
  (`--no-default-features --features jian-server-bin/local`), and the comment at `:110` ("macOS and Windows
  run only the gateway of the desktop app"). macOS and Windows then check `jian-app`,
  `jian-remote` and `jian-computer-use` instead.
- `Makefile:8` (`.PHONY` entry) and `:58-60` (`rust-local`).
- `README.md:24` (the Local edition), `crates/AGENTS.md:4` (still true: the Tauri host stays in
  the workspace).
- `skills/builtin/about-jian.md:62, 91, 95, 111, 118` (the desktop app's gateway, its browser,
  the screen and the notifications) and `skills/builtin/coding.md:12` ("gateway is the desktop
  app"). Per `AGENTS.md`, they change in the same task as the behaviour.

### What looks local but stays

`LOCAL_KEY_ID = "local"` (`crates/jian-store/src/secrets/keys.rs:20`), the self-hosted tenant
slug `"local"` (`crates/jian-store/src/tenant.rs:11`), the `local-process` capability, the import
of v1 desktop data (`crates/jian-import`, `bins/jian-server/README.md:116-121`) and its fixtures: none of
them is the desktop edition.

## Against the jian-cloud spec

`docs/cloud-control-plane/jian-cloud/spec.md` § decision 6 says "Without an account, the desktop
app runs the local gateway, as today", and § 9.4 that the local gateway stops running external
effects after sign-in. The owner's LUC-142 decision replaces both: there is no local gateway, with
or without an account. § 9.1 (sign-in through `/connect`) and § 9.2 (this computer becomes a
`jrm_` machine) are what this part builds. § 9.3 (a one-time import of the local data) is an open
question below.

## Open questions for Lucas

1. **Screen: WebRTC now or never?** The issue says "best performance possible, even if with
   WebRTC". This spec keeps the per-action screenshot, adds the remote path, and measures (D9)
   before any WebRTC, because the agent reads one picture per step and WebRTC needs TURN and a
   second transport. Is that the call, or do you want a live view for the person in Part D?
2. **Data already on the desktop.** Removing the embedded gateway leaves its Postgres in the data
   folder (`ProjectDirs` "jian") unread. Does Part D owe the one-time import of jian-cloud spec
   § 9.3 (local data up to the tenant), or has no v2 desktop shipped, so there is nothing to
   carry and the folder is simply left alone?
3. **Sessions expire after 30 days, with no refresh** (jian-cloud `SESSION_TTL`). Is signing in
   again once a month acceptable, or does jian-cloud need a refresh (a jian-cloud task, not this
   part)?
4. **The agent's browser in the app goes.** Today the person sees, in the app, the WebKit page an
   agent drives (`browser.rs`, `jian-webview`). On a remote gateway the page is on the server.
   Accept losing that view in Part D?
5. **The Mac stays awake while the app runs**, as the standalone Jian Remote does, so remote agents
   can always reach it. Today it stays awake only while local agents work. Accept, or only while a
   task for this machine runs?
