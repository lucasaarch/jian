# Part D: the desktop app becomes a Cloud client — design

Status: approved by Lucas on 2026-12-03, with the decisions below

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
  control needs the best performance possible, even if with WebRTC. (Lucas's answer of 3 Dec
  rules WebRTC out: the screenshot path gets fast instead. See "Decisions from Lucas" at the end.)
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
  today, and the app's integrated browser, the same way, through the same machine link.
- The screenshot is never the bottleneck of a step: it is captured once the screen has settled,
  compressed before it is sent, and comes back with the action that changed the screen.
- The Mac is held awake only while a task for this machine runs.
- `jian-server` has no `local` edition left: one edition fewer to build, test and reason about.

## Non-goals

- No offline mode with local agents. Without the network the app cannot do anything useful.
- No WebRTC, no TURN and no live screen video (see "Screen control performance"): the agent keeps
  the flow action → screenshot → look at what changed → action.
- No import of the embedded gateway's data into the tenant, and no migration: that folder is
  ignored.
- No account picker or multi-tenant switch in the app: jian-cloud is single-user (addendum C1–C3)
  and its `/connect` has no picker.
- No refresh endpoint in this part: jian-cloud issues a 30-day session and no refresh today. Lucas
  wants one; it is a separate jian-cloud issue and the app uses it when it exists (see "Session
  refresh").
- No change to jian-cloud in this part. Where the app needs something jian-cloud does not do, this
  document says so and leaves it to a jian-cloud task.
- No relay or tunnel work: G3.3 (gateway relay client) and G5.x (phone tunnel and pairing) are
  their own tasks. Part D only adds the screens that use them.

## Architecture

```text
Jian.app (Tauri host, package jian-app)
├── panel (React, apps/jian/src)  ── HTTPS + WSS, Bearer js_ or owner token ──▶  gateway (Cloud tenant or own jian-server)
├── session store (Rust)          ── OS keychain: gateway URL + credential (+ refresh token, when there is one)
├── login (Rust)                  ── PKCE ──▶ jian-cloud /connect, /api/connect/token
├── machine (jian-remote lib)     ── WSS /v1/machines/connect, Bearer jrm_ ──▶ same gateway
│   ├── computer helper           ── this same executable, run as a helper (computer::helps)
│   ├── integrated browser        ── jian-webview, driven by browser tasks of the same link
│   └── awake                     ── held only while a task runs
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
| Lifetime | 30 days (`SESSION_TTL`, jian-cloud), renewed through the refresh once jian-cloud has one | until the owner changes it |
| On `401` | refresh if there is a refresh token, else delete the keychain entry and go back to Welcome | delete the keychain entry, back to Welcome |

Both are owner principals (`is_owner` is `TokenKind::Owner | Session | Device`,
`crates/jian-server/src/http/auth.rs:53`), so the panel needs no branch on which one it holds.
The v2 gateway still has `JIAN_API_TOKEN`: `bins/jian-server/src/owner_token.rs` takes it when set (at
least 32 characters) and otherwise writes `owner.token` in the data folder.

### Where the credential is kept

In the OS keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux), through
the `keyring` crate in the Tauri host, under the service `app.usejian.desktop` (the bundle
identifier). One entry holds `{ kind: "cloud" | "own", gateway_url, token, expires_at?, refresh_token? }`
(the refresh token sits with the session it renews, never apart); a second holds the machine
token. Never a file in the app data folder, never `localStorage`: the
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
  `400 { error: "invalid_grant" | "invalid_request" }`. There is no refresh yet.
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
   `{ kind: "cloud", gateway_url, token, expires_at }` (and the refresh token, once the response has
   one) to the keychain, and tells the panel to
   load (`session_changed` event).

Loopback, not `jian://connect`: both are accepted by B11, but loopback needs no URL scheme
registration per OS, no `tauri-plugin-deep-link`, and no single-instance hand-off of the URL; and
no other app can claim the redirect, which a custom scheme allows on some systems. `jian://` stays
accepted by jian-cloud for a later client that cannot listen (the phone).

`<cloud>` is a build-time constant of the app (`JIAN_CLOUD_URL` when the app is built, the
production URL otherwise), never typed by the person.

### Session refresh (outside Part D)

Lucas wants the `js_` session to be refreshable. That is jian-cloud work, tracked as its own issue
there ("a refresh endpoint to be defined there"), and Part D does not design its API or change
jian-cloud. It is an external dependency: the app only reserves where the refresh token lives (the
keychain entry above, next to the session) and the one place that uses it (the `401` handling
below). When the endpoint exists, the sign-in's token response carries the refresh token and the
host stores it; no other part of the app changes.

### Expiry and sign-out

- Any `401` from the gateway (HTTP or the WS close): if the entry has a `refresh_token`, the host
  asks jian-cloud's refresh endpoint once and stores the new session; if there is none, or the
  refresh is refused, it deletes the panel credential from the keychain and shows Welcome. Until
  jian-cloud ships the refresh, no entry has one, so the person signs in again after the 30 days;
  the app shows nothing special before that.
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
- **Browser.** The app's integrated browser (`crates/jian-webview`, shown by
  `apps/jian/src-tauri/src/browser.rs`) is a capability of this machine, driven by the remote agent
  the same way as the screen (see "The integrated browser through the machine link").
- **Awake, only while there is a task.** Lucas's rule: the Mac is held awake only while a task
  for this machine is in progress, not for as long as the app is open.
  - Today: the standalone worker holds the Mac awake for its whole life
    (`jian_remote::computer::macos::hold_worker_awake()`, `bins/jian-remote/src/run.rs:57`: a
    `caffeinate -i -w <pid>`, a no-op off macOS), and the tray holds a separate `keepawake` while
    local agents work (`apps/jian/src-tauri/src/tray.rs:104`, every OS). Neither exists in the
    embedded worker yet.
  - In the app: the worker counts the tasks it is running (`worker/tasks.rs`: `start` adds one,
    the end of the spawned task removes it; any kind counts, whether a computer action, a shell
    command, a file operation or a browser task) and publishes the count on a `watch` channel
    (`Worker::busy()`). A follower on a thread of its own, since on Windows the lock belongs to the
    thread that took it, takes the wake lock (`keepawake`, idle sleep only, as `tray.rs` does
    today) when the count goes above 0 and drops it when the count is back to 0, after a 30 s
    linger that covers the model's turns between two actions of one run. Nothing is held while the
    app is open and idle, and nothing for the person's own use of the app.
  - The standalone `jian-remote` is unchanged: it is a service someone installed so the computer
    stays reachable, and it keeps its whole-life hold.
  - A consequence to know, not to fix here: a Mac that sleeps by itself is offline to the gateway
    (the worker's socket drops), and nothing wakes it. The agent then gets the existing
    "machine offline" answer. The display wake before a screen action (`macos::prepare`) is
    separate and stays.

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

## The integrated browser through the machine link

The app has an integrated browser, and Lucas wants it to stay: the agent interacts with it exactly
as it does with the machine through Computer Use, so `jian-webview` travels with `jian-computer-use`
and `jian-remote`, embedded in the app. Nothing of it is deleted.

How it works today:

- The agent's `browser_*` tools (`crates/jian-server/src/machines/browser_tools.rs`) work over a
  `jian_browser::Sessions` on a `Browser` (`crates/jian-browser/src/lib.rs`: `Browser::open`,
  `open_named`, `front`; `Session::navigate`, `page`, `evaluates`, `input`, `text`, `screenshot`,
  `pdf`, `close`). The reading and acting helpers (`jian_browser::read`, `act`) only need
  `Evaluates::evaluate` and `Session::input`.
- The embedded gateway gets the system's web view as that `Browser`:
  `apps/jian/src-tauri/src/gateway.rs:28` calls `jian_webview::browser(shutdown, folder)` on the
  thread of the windows and passes it to `run_desktop_gateway`, which wraps it in
  `BrowserFlags::with_own(...)` (`bins/jian-server/src/desktop.rs:489`,
  `bins/jian-server/src/browser_flags.rs:120`). `apps/jian/src-tauri/src/browser.rs` shows those
  pages to the person (tabs, the agent's page, downloads). The panel code is macOS only
  (`#[cfg(target_os = "macos")]` in `browser.rs` and in `jian-webview`'s `panel`).
- On a Cloud gateway the same tools would drive the server's own engine (Obscura or Chromium), not
  the person's.

What Part D does:

- **The browser stays in the app.** The host creates it itself (the `jian_webview::browser(..)` call
  moves out of `gateway.rs`, which goes) and hands it to the embedded worker as
  `WorkerConfig.browser: Option<Arc<dyn jian_browser::Browser>>`. `jian-remote` gains a dependency
  on `jian-browser` for the traits only. `browser.rs` keeps showing the pages.
- **A new capability, `browser`** (`CAP_BROWSER`, next to `CAP_COMPUTER_*`,
  `crates/jian-protocol/src/machine.rs:70-82`), advertised only when `WorkerConfig.browser` is set:
  the app on macOS, never the standalone `jian-remote`, never a build without a web view.
- **A new task, `TaskSpec::Browser(BrowserTask)`** (`crates/jian-protocol/src/machine/task.rs`), one
  task per operation of the traits above (open by name, navigate, page, evaluate, input, text,
  screenshot, pdf, close, and the small ones the traits have: dress, leave, rest, follow, front). A
  page is named by an id the open answer carries. The hub (`machines/hub.rs:305`, `can_run`) sends
  it only to a machine that advertises `browser`; the worker runs it on its `Browser` and answers in
  `TaskResult`.
- **A `MachineBrowser` on the gateway**, which implements `jian_browser::Browser` over the hub for
  the conversation's machine (`machines/thread_machine.rs`). Its sessions implement
  `Evaluates::evaluate` as a browser task, so the `jian_browser` read and act code runs unchanged
  and the `browser_*` tools do not change. `runs/run_job/tools.rs:76-78` builds the run's sessions
  over the machine's browser when the conversation's machine advertises `browser`, and over the
  gateway's own engine as now otherwise. Pages stay kept per tenant, agent and conversation.
- **Same isolation as the screen.** A browser task reaches only the calling tenant's own machine,
  and a machine token cannot send one. The page runs on the person's computer, so it reaches the
  network the person has, as the desktop browser does today and as a shell task on that machine
  does; `browser_policy()` keeps governing only the gateway's own engine.
- **It counts as a task** for the wake lock (see "Awake, only while there is a task").

Not checked here: everything that needs Tauri or WebKit (`jian-webview`'s macOS code, `browser.rs`,
the host's wiring) does not build off macOS, so it is marked in the plan and checked on a Mac.

## Screen control performance

Lucas's decision: no WebRTC. The agent's flow stays action → screenshot → look at what changed →
action, and Part D makes the screenshot not be the bottleneck of a step: lowest latency, compressed
before it is sent. A measurement proves each change; the change that does not show its number is
not kept. The TURN service, the media stack and the second authenticated transport that WebRTC
would bring are not built, and a live human view is not a goal.

### How the screen travels today

- The model works in discrete steps: it asks for a screenshot, picks a coordinate, acts, and asks
  again ("Take a screenshot first, and again after what changes the screen",
  `crates/jian-server/src/machines/computer_tools.rs`). The result of an action is only the word
  "done" (`said`, same file), so "act, then look" is two tool calls, two task round trips and
  two model turns.
- Before every action the worker prepares the Mac: `ComputerSession::act`
  (`crates/jian-remote/src/computer/session.rs:434`) runs `macos::prepare`, which calls
  `ui_state(helper, true)` (`crates/jian-remote/src/computer/macos.rs`). `true` skips the 5 s cache
  and starts the helper as a child process (`--session-status`) every time; in the app the helper
  is Jian.app's own executable. A locked or asleep screen adds a second probe and a display wake of
  about 3 s.
- A screenshot is two helper requests, `geometry` and `screenshot`
  (`session.rs:269-281`). The helper captures once and scales and encodes up to three times
  (`crates/jian-computer-use/src/lib.rs:103-115`), as a JPEG fitted under `DEFAULT_MAX_BYTES` =
  280 000 bytes: 1600 px wide at quality 42, then (1440, 38), then (1280, 34)
  (`crates/jian-computer-use/src/screenshot.rs:27-30`).
- The JPEG is base64 inside a JSON line from the helper, then in `TaskResult.stdout` as JSON in a
  text frame on the worker socket (`session.rs:314`, `computer/outcome.rs:88`). A result fits
  `RESULT_BUDGET_BYTES` = 480 000 and a frame `MAX_TEXT_FRAME_BYTES` = 1 MiB
  (`crates/jian-protocol/src/machine.rs:42-46`). Base64 adds a third: about 375 KB on the wire for a
  280 KB shot. The worker's transport can already send a binary frame
  (`crates/jian-remote/src/transport/ws.rs:125`), but the gateway reads only text frames from a
  worker (`crates/jian-server/src/machines/worker_ws.rs:83,207`).

### What Part D changes

Each row has the number the measurement has to show, on the same 50-step task, signed build,
against the Cloud gateway, compared with the baseline taken before the first change.

| # | Change | Where | The number it must show |
|---|---|---|---|
| 1 | Probe the session only when the last known state was not unlocked: `prepare` reads the cached state (5 s) first and forces a probe only if it is not `Unlocked`. A screen that locks inside those 5 s is noticed one action later, and a refused action still names the lock. | `computer/macos.rs` (`prepare`) | `prepare` time per action: median under 5 ms on an unlocked screen (today one process start per action) |
| 2 | One helper request per screenshot: the `screenshot` reply carries the geometry the helper already reads, and the worker stops sending `geometry` first. | `jian-computer-use/src/lib.rs`, `computer/session.rs:269` | helper requests per screenshot: 2 → 1; helper time per screenshot down by one round trip |
| 3 | Capture once the screen has settled: the `screenshot` request takes `settle_ms`; the helper compares a small thumbnail every 50 ms (or a capture time, if longer) and captures when two in a row match, at most 600 ms. | `jian-computer-use/src/lib.rs`, `screenshot.rs`, `platform.rs` | screenshots that differ from one taken 500 ms later: under 2%; added wait: median under 150 ms |
| 4 | The picture comes back with the action: `ComputerTask` (`crates/jian-protocol/src/machine/computer.rs:67`) gets `after: bool`, true for click, type, key, scroll and drag; the worker takes the settled screenshot in the same task, and the `computer` tool returns it with the action's result. The seat's "look again" mark clears with it. An older worker ignores the field and the tool falls back to asking for a screenshot. | `computer.rs`, `computer/session.rs`, `computer_tools.rs` | tool calls and model turns per step: 2 → 1; wall time per step |
| 5 | Compress to what the model needs: retune the tries and the budget (`TRIES`, `DEFAULT_MAX_BYTES`, `screenshot.rs:27-30`) to the smallest width and quality at which the 50-step tasks still succeed as they do today. | `jian-computer-use/src/screenshot.rs` | median JPEG bytes at least 30% under today's, same task success |
| 6 | An unchanged screen sends no picture: the worker keeps a hash of the last JPEG per seat; if the picture after an action is identical, `ComputerOutcome` says `unchanged` with no bytes and the tool tells the model the screen did not change (it still has the last picture). An explicit screenshot always carries its bytes, so a model that lost the last picture gets it back. | `computer/session.rs`, `computer/outcome.rs`, `computer_tools.rs`, protocol | bytes on the wire and image tokens on steps where nothing changed: 0 |
| 7 | The JPEG as a binary frame, not base64 in JSON: the worker sends it as a binary frame tied to the task id right before the result, and the gateway accepts it. This is the last change and is kept only if the numbers still show a saving of at least 15% of the capture-to-gateway time; otherwise it is dropped from the task. | `computer/outcome.rs`, `transport/ws.rs`, `worker_ws.rs` | wire bytes −25% (375 → 280 KB); base64 encode and decode time gone |

### The measurement

Per action, with the existing `tracing` spans and no new telemetry: `prepare_ms`, `capture_ms`,
`encode_ms`, `settle_ms`, JPEG bytes, bytes on the wire, worker↔gateway RTT, gateway task time
(sent → result), model call time, and model turns per step. The baseline is the current code on a
signed build against the Cloud gateway, 50 steps of a real task; then the same after each change.
The numbers go in `docs/cloud-control-plane/desktop/screen-measurements.md` and in the release
note. The target for the whole: the median time from "action sent" to "the picture is in the
model's hands" at least halves, and one step costs one model turn, not two.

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

`tray.rs` ("N agents are working"; its own keep-awake goes, see "Awake, only while there is a task") and `notices.rs` (system notifications when a run
ends while the window is hidden) read `jian_server_bin::desktop::WorkingWatch` and `EndedWatch`, channels of
the in-process gateway (`crates/jian-server/src/runs/working.rs`). They move to the client socket
the panel already holds: the panel forwards run started/ended events to the host through a Tauri
command, and the host keeps its tray and notification code. The window keeps hiding on close: with
no local agents it only keeps the machine worker and the notifications alive. Keeping them alive
does not keep the Mac awake.

## Dependencies on unfinished work

| Piece | Needs | Until then |
|---|---|---|
| Pair a phone | G5.3 (`POST /v1/phones/pairing`), G5.1–G5.2 (tunnel), and a relay key on the gateway | hidden |
| Official integrations | G3.3 (gateway relay client), G1.2 generic connect routes, and a relay key | hidden |
| Sign in to the Cloud | jian-cloud B11 (done, `8e2772e`) and a deployed jian-cloud with `JIAN_GATEWAY_URL` | n/a |
| Remote `computer` | the hub path of D7, in this part | the agent has no `computer` tool on a remote gateway |
| Remote integrated browser | the `browser` capability and task of D13, in this part | the agent's `browser_*` tools use the gateway's own engine, if it has one |
| Session refresh | a refresh endpoint to be defined in jian-cloud (a separate issue there, outside Part D) | the app goes back to Welcome when the 30-day session ends |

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
  the owner token, `127.0.0.1:4410` (493) and `BrowserFlags::with_own(webview)` (489); the
  `Computer` and `HelperCommand` re-exports (34, 200, 338, 422, 454, 485). The rest of the module is the
  server's own lifecycle, used by `bins/jian-server/src/main.rs` (`master_keys`, `default_data_dir`,
  `prepare`, `serve`, `close`, `init_observability`, `MAX_BLOCKING_THREADS`): it stays, and the
  module is renamed `lifecycle.rs`, since no desktop is left in it. The server binary keeps its
  own embedded Postgres (`bins/jian-server/src/main.rs:205`) for self-hosting. With the module
  goes the one caller of `BrowserFlags::with_own` and the `own` field it fills
  (`bins/jian-server/src/browser_flags.rs:6,120`): the web view no longer enters the gateway, it
  enters the worker (see "The integrated browser through the machine link").
- What the embedded gateway left in the person's data folder (its Postgres, `master.key`, owner
  token) is ignored: no import, no migration, no cleanup. Lucas's answer: no v2 desktop shipped,
  so there is nothing to carry.
- `bins/jian-server/src/lib.rs:3,9` ("shared by the `jian` command and the Tauri desktop host") and
  `bins/jian-server/src/main.rs:1,4`: doc comments.
- `apps/jian/src-tauri/src/gateway.rs` (73 lines): deleted.
- `apps/jian/src-tauri/src/browser.rs` (352 lines, the panel showing the agent's WebKit page):
  **stays**. It keeps showing the integrated browser; the agent now drives it from the remote
  gateway through the machine link, like computer use (task D13). The host, not `gateway.rs`,
  creates the browser it shows.
- `crates/jian-webview` (16 files): **stays**, with `jian-computer-use` and `jian-remote`, which
  come embedded in the app. Its users are `apps/jian/src-tauri/src/{gateway,browser}.rs`
  (`rg -l jian_webview` finds no other crate; `crates/jian-browser/src/lib.rs:13` mentions it in
  a comment, which D6 rewords) and the workspace dependency `Cargo.toml:68`, which stays. Only
  the `gateway.rs` call site goes.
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
| `jian-webview` | kept: the integrated browser, driven through the machine link (D13) |
| `keepawake` | kept, moved from `tray.rs` to the machine: held only while a task for this computer runs (D8) |
| `jian-computer-use` | kept: the helper and the TCC prompts |
| `tauri` (tray-icon), `tauri-plugin-{autostart,opener,single-instance}`, `serde`, `tokio`, `tokio-util`, `tracing` | kept |
| `mac-usernotifications`, `objc2`, `notify-rust` | kept: notifications |
| added: `jian-browser` (traits only, for the web view's `Browser`), `jian-remote`, `keyring`, `reqwest`, `sha2`, `base64`, `getrandom`, `url` | the worker, the keychain, the token exchange and PKCE; all but `keyring` are workspace dependencies already (`Cargo.toml:24,27,92,97,123`) |

### CI, Makefile, docs and skills

- `.github/workflows/rust.yml:139-143`: the "clippy, local" and "tests, local" steps
  (`--no-default-features --features jian-server-bin/local`), and the comment at `:110` ("macOS and Windows
  run only the gateway of the desktop app"). macOS and Windows then check `jian-app`,
  `jian-remote` and `jian-computer-use` instead.
- `Makefile:8` (`.PHONY` entry) and `:58-60` (`rust-local`).
- `README.md:24` (the Local edition), `crates/AGENTS.md:4` (still true: the Tauri host stays in
  the workspace).
- `skills/builtin/about-jian.md:62, 91, 95, 111, 118` (the desktop app's gateway; its browser,
  which stays and is driven through the machine link; the screen and the notifications) and `skills/builtin/coding.md:12` ("gateway is the desktop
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
`jrm_` machine) are what this part builds. § 9.3 (a one-time import of the local data) is dropped:
no v2 desktop shipped.

## Decisions from Lucas (2026-12-03)

1. **WebRTC: out.** The flow stays action → screenshot → look → action, and Part D makes the
   screenshot fast: measured, then optimized and compressed (task D9).
2. **No import of the desktop v2 data:** v2 never shipped; the embedded gateway's data folder is
   ignored.
3. **Session: he wants a refresh.** It is a separate jian-cloud issue, outside Part D; the app
   uses the refresh when it exists, and goes back to the login until then.
4. **The integrated browser stays** with `jian-webview` and `browser.rs`; the remote agent drives
   it through the machine link, like computer use (task D13).
5. **The Mac is awake only while a task for this machine runs** (computer use, command, browser),
   not the whole time the app is open.
