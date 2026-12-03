# Part D: the desktop app as a Cloud client — implementation plan

Status: approved by Lucas on 2026-12-03, with the decisions below

> **For agentic workers:** one task is one commit. Steps use checkbox (`- [ ]`) syntax for
> tracking. Read `docs/cloud-control-plane/desktop/spec.md` first; its decisions and Lucas's
> answers of 2026-12-03 (the last section here) are binding.

**Goal:** the app (`apps/jian`, Tauri host `apps/jian/src-tauri`, package `jian-app`) embeds no
gateway. It signs in to the Cloud (PKCE, a `js_` session) or to an own server (URL plus
`JIAN_API_TOKEN`), keeps the credential in the OS keychain, runs Jian Remote as a library so this
computer is a machine of the tenant (its screen and its integrated browser driven by the remote
agent, the Mac awake only while a task runs), and the `local` edition leaves `jian-server`.

**Architecture:** first the panel learns to send a token (D1), then the host keeps one and gets it
(D2, D3). The tray and notices move off the in-process gateway (D4), which then leaves the app
(D5) and the server (D6). In parallel the gateway learns to drive a remote screen (D7), which the
embedded worker (D8) then serves. D9 makes the remote screenshot fast: it measures, optimizes and
measures again. D13 exposes the integrated browser through the same machine link. D10–D12 are the
new screens; D11 and D12 wait for G3.3 and G5.3.

**Tech stack:** Rust 1.99.1, Tauri 2, axum 0.8, `keyring` (new), `reqwest` 0.13 (workspace),
React + Vite + TypeScript, Biome, Storybook played in WebKit (`make stories`).

**Names:** LUC-157 renames `bins/jian` to `bins/jian-server` (package `jian-server-bin`, binary
`jian-server`) and `jian-remote-cli` to `jian-remote-bin`. This plan uses the new names. A task
that starts before LUC-157 lands uses the old paths and the same lines.

## Global constraints

- Rules in `AGENTS.md`, `crates/AGENTS.md`, `crates/CLAUDE.md`: English in the product; no
  `unwrap`/`expect` outside tests; libraries never read the environment; secrets never logged.
- A built-in skill that describes a changed behaviour changes in the same task
  (`skills/builtin/about-jian.md`, `skills/builtin/coding.md`).
- Protocol types change in `crates/jian-protocol`, then `make protocol-gen`; never edit
  `packages/protocol/src/generated` by hand.
- A credential never goes to a file, `localStorage`, a log or a URL query.
- **Standard gate**, on what the task touched:
  - Rust: `cargo nextest run --locked -p <crates>`, `cargo clippy -p <crates> --all-targets --locked -- -D warnings`
    (default build and `--no-default-features --features cloud` when `jian-server` changed),
    `cargo fmt --all --check`, `cargo check --workspace --all-targets --locked`.
  - Host: `cargo clippy -p jian-app --all-targets --locked -- -D warnings`, and on macOS
    `cargo check -p jian-app --target aarch64-apple-darwin`.
  - Panel: `pnpm --filter @jian/app exec tsc --noEmit`, `make lint` (Biome, warnings are
    errors), and `make stories` (WebKit, macOS only) for the stories the task added or changed.
  - `make protocol-check` when `crates/jian-protocol` changed.
  - Report what did not run (for example `make stories` off macOS). A passing story does not show
    that a screen looks right; the owner checks screens by hand.
- Commits are conventional, one per task, with no AI attribution. D9 is the exception: one
  commit per numbered change, because each stands or falls by its own number.
- Anything that needs Tauri or WebKit (`jian-app`, `jian-webview`'s macOS code, `browser.rs`) does
  not build on Linux: it is checked on a Mac, and a task says so where it applies.

## Order and parallelism

```text
D1 ─▶ D2 ─▶ D3 ─┐
                ├─▶ D5 ─┬─▶ D6
D4 ─────────────┘        └─▶ D8 ─▶ D9
D7 ────────────────────────▶ D6, D8
D8 ─▶ D13   (D13 also needs D5: the host owns the web view)
D2 ─▶ D10
G3.3 + G1.2 ─▶ D11        G5.1–G5.3 ─▶ D12
```

- Start with D1, D4 and D7: none needs G3.3 or G5, and they touch different files (D1 the auth
  extractor and the panel's fetch layer, D4 the host's tray/notices and the panel's socket
  handler, D7 `machines/`).
- D5 needs D3 (the app must reach a gateway before its own goes) and D4 (the tray stops reading
  the in-process gateway).
- D6 needs D5 (nothing builds `--features local` any more) and D7 (the hub path replaces the
  in-process screen it deletes).
- D8 needs D2 (a credential to register with), D5 (the host no longer links the gateway's
  `Computer`) and D7 (the gateway can use what the worker offers).
- D13 needs D8 (the worker it extends) and D7 (the hub path it mirrors). D9 and D13 both change
  `crates/jian-protocol` and run `make protocol-gen`: land one, then the other.
- D10 needs only D2. D11 and D12 are written now but wait for their G tasks.
- Session refresh is not a task here: it is a jian-cloud issue (see the last section). D2 and D3
  only reserve where the refresh token goes.

### Task D1: A token on every panel request and on the client socket

No dependency. The panel still talks to the embedded gateway after this task; it sends a token
only when it has one, which it does not before D2.

**Files:**
- Modify: `crates/jian-server/src/http/auth.rs` (the token from `Sec-WebSocket-Protocol` on the
  `/v1/ws` upgrade only), `crates/jian-server/src/events/client_ws.rs` (answer the `jian.v1`
  subprotocol), `crates/jian-server/src/http/router.rs` (`desktop_origins()` gains
  `http://127.0.0.1:4420`, the Tauri dev origin)
- Modify: `apps/jian/src/platform/gatewayApi.ts` (`request` adds `Authorization`),
  `apps/jian/src/platform/threadsApi.ts:156` and `artifactsApi.ts:94` (go through `request` or
  the same header helper), `apps/jian/src/platform/gatewaySocket.ts:39,116` (the subprotocols)
- Test: `crates/jian-server/tests/gateway/client_socket_token.rs` (new, a `mod` line in
  `tests/gateway/main.rs`); `ROUTES`/`ROUTE_TESTS` stay as they are (no new route)

- [ ] **Step 1: Write the failing tests:** `a_socket_with_the_owner_token_subprotocol_is_the_owner`,
  `a_socket_with_a_session_token_subprotocol_is_the_owner`,
  `a_socket_with_a_machine_token_subprotocol_is_refused`,
  `a_socket_with_a_token_of_another_tenant_never_sees_this_tenants_events` (`TwoTenants`),
  `the_subprotocol_token_is_ignored_on_plain_http_routes`,
  `a_token_in_the_query_string_is_not_accepted`.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-server client_socket_token` and see
  them fail.
- [ ] **Step 3: Implement** the fallback in the extractor: only for a `GET /v1/ws` with
  `Upgrade: websocket`, read `Sec-WebSocket-Protocol`, require `jian.v1`, take the value after
  `jian.token.`, authenticate it like a bearer, and answer `jian.v1`. The header wins when both
  are present. Never log the header.
- [ ] **Step 4: Panel:** one `authHeaders()` in `gatewayApi.ts` reads the credential from the
  in-memory session (a module value set by D2; empty until then), used by every `fetch`;
  `gatewaySocket.ts` opens with `['jian.v1', 'jian.token.' + token]` when there is a token.
- [ ] **Step 5: Run** the standard gate (Rust for `jian-server`; panel `tsc`, `make lint`).
- [ ] **Step 6: Commit** `feat(server): accept the owner's token on the client socket`.

### Task D2: The session in the keychain, Welcome, and own server

Depends on D1.

**Files:**
- Create: `apps/jian/src-tauri/src/session.rs` (the keychain entry and the Tauri commands
  `session_current`, `session_set_own`, `session_clear`, the `session_changed` event)
- Modify: `apps/jian/src-tauri/Cargo.toml` (`keyring`, `reqwest`, `url`), `apps/jian/src-tauri/src/lib.rs`,
  `apps/jian/src-tauri/src/main.rs` (register the commands)
- Modify: `apps/jian/src/components/Welcome.tsx` ("Use your own server" link and form),
  `apps/jian/src/hooks/useGatewayConnection.ts` (the gateway URL comes from the session, not
  `LOCAL_GATEWAY_URL`), `apps/jian/src/platform/desktop.ts` (the commands), `apps/jian/src/App.tsx`
  (no session: Welcome; a `401`: `session_clear`, then Welcome)
- Test: `apps/jian/src-tauri/src/session/tests.rs`, `apps/jian/src/components/Welcome.stories.tsx`

- [ ] **Step 1: Write the failing tests:** `an_own_server_url_over_http_is_refused_unless_private_or_loopback`,
  `a_machine_token_is_refused_as_the_panel_credential` (a fake gateway answers `/v1/me` with a
  machine principal), `clearing_the_session_removes_the_keychain_entry` (with the `keyring` mock
  credential builder), `the_session_is_never_written_under_the_data_folder` (walks the folder
  after a set), `a_refresh_token_is_kept_and_cleared_with_its_session` (mock keychain), and the stories `WelcomeSignedOut`, `WelcomeOwnServerForm`,
  `WelcomeOwnServerRefused` with play functions.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-app session` and see them fail.
- [ ] **Step 3: Implement** `session.rs`: service `app.usejian.desktop`, one entry `panel`
  holding `{ kind, gateway_url, token, expires_at, refresh_token }` as JSON (`refresh_token` is
  optional and empty until jian-cloud has a refresh; it lives with the session, in the keychain
  and nowhere else). A `401` goes through one function, `session::expired()`, which today clears
  the entry. When jian-cloud's refresh exists (a separate issue there, outside Part D), that
  function is where the host calls it before clearing, and the sign-in of D3 stores the token it
  returns; `session_set_own` checks the URL
  (https, or http only for loopback and private addresses) and `GET /v1/me` with the token, and
  stores only an owner answer. Where no keychain is available the session lives in memory only.
- [ ] **Step 4: Panel:** Welcome shows "Sign in" (disabled until D3) and the discreet "Use your
  own server" link; the form asks for the URL and the token (a password field). `appStore` keeps
  `lastConnectedGatewayUrl` only.
- [ ] **Step 5: Run** the standard gate (host and panel; `make stories ONLY=welcome` on macOS).
- [ ] **Step 6: Commit** `feat(desktop): keep the session in the keychain and sign in to an own server`.

### Task D3: Sign in to the Cloud (PKCE over loopback)

Depends on D2. Needs a running jian-cloud with B11 (`8e2772e` or later) for the manual check.

**Files:**
- Create: `apps/jian/src-tauri/src/login.rs` (verifier, challenge, `state`, the one-shot
  loopback listener, the token exchange)
- Modify: `apps/jian/src-tauri/Cargo.toml` (`sha2`, `base64`, `getrandom`),
  `apps/jian/src-tauri/build.rs` or `lib.rs` (`JIAN_CLOUD_URL` at build time, the production URL
  by default), `apps/jian/src/components/Welcome.tsx` ("Sign in" works; a waiting state with
  "Cancel")
- Test: `apps/jian/src-tauri/src/login/tests.rs`

- [ ] **Step 1: Write the failing tests:** `the_challenge_is_the_s256_of_the_verifier`
  (RFC 7636 appendix B vector), `the_verifier_is_43_base64url_chars`,
  `a_callback_with_another_state_is_refused_and_ends_the_attempt`,
  `a_second_callback_is_not_answered`, `the_listener_binds_loopback_only`,
  `no_callback_within_ten_minutes_ends_the_attempt` (paused clock),
  `an_invalid_grant_answer_stores_nothing` (a fake `/api/connect/token`),
  `a_good_answer_stores_the_gateway_url_and_the_session` (the fake answers
  `{ token, expiresAt, gatewayUrl }`).
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-app login` and see them fail.
- [ ] **Step 3: Implement** the flow of spec § "The app's flow": bind `127.0.0.1:0`, open
  `<cloud>/connect?…` with `tauri-plugin-opener`, compare `state` in constant time, exchange the
  code, store `{ kind: "cloud", … }`, emit `session_changed`. The callback page is static text.
  The token response is read as `{ token, expiresAt, gatewayUrl }` and, once jian-cloud's refresh
  exists, with its refresh token, which goes into the same keychain entry. Nothing here invents
  that API.
- [ ] **Step 4: Run** the standard gate, then by hand against a local jian-cloud
  (`JIAN_CLOUD_URL=http://127.0.0.1:<port>` at build): sign in, see the panel load, quit and
  reopen without signing in again.
- [ ] **Step 5: Commit** `feat(desktop): sign in to the Cloud with PKCE`.

### Task D4: The tray and notices from the client socket

No dependency. Works against the embedded gateway too, so it can land before D5.

**Files:**
- Modify: `apps/jian/src-tauri/src/tray.rs` ("N agents are working" from a count the panel
  sends; its `keepawake` stays until D8 moves the wake lock to the machine's tasks), `apps/jian/src-tauri/src/notices.rs` (an ended run arrives as a
  command from the panel, not from `EndedWatch`), `apps/jian/src-tauri/src/lib.rs` (the
  commands `runs_working`, `run_ended`)
- Modify: the panel's `Threads` topic handler (`apps/jian/src/platform/gatewaySocket.ts` and its
  store) to forward what the tray and notices need
- Modify, only if the `Threads` deltas do not say when a run starts and ends:
  `crates/jian-protocol/src/client/events.rs` and the server's thread events (a run-state delta)
- Test: `apps/jian/src-tauri/src/notices.rs` tests (existing module), panel story for the forwarder
  if it has a visible part

- [ ] **Step 1: Check** whether the `Threads` topic (`crates/jian-protocol/src/client/events.rs:20`)
  already carries run start and end; write down which delta in the commit message.
- [ ] **Step 2: Write the failing tests:** `a_run_ended_while_hidden_notifies_once`,
  `a_run_ended_while_in_front_does_not_notify`, `the_tray_counts_agents_from_the_panel`, and on
  the server, if a delta is added, `run_state_deltas_reach_only_this_tenants_sockets`
  (`TwoTenants`).
- [ ] **Step 3: Implement.** The host keeps its notification and tray code; only the source
  changes.
- [ ] **Step 4: Run** the standard gate (`make protocol-check` if a delta was added).
- [ ] **Step 5: Commit** `refactor(desktop): tray and notices follow the client socket`.

### Task D5: The app embeds no gateway

Depends on D3 and D4.

**Files:**
- Delete: `apps/jian/src-tauri/src/gateway.rs`. **Stay:** `apps/jian/src-tauri/src/browser.rs` and
  `crates/jian-webview/` (16 files), the integrated browser; the remote agent drives it through
  the machine link, like computer use (D13).
- Modify: `apps/jian/src-tauri/Cargo.toml` (drop `jian-server-bin` with `features = ["local"]`;
  `jian-webview` stays, as does its workspace dependency at `Cargo.toml:68`),
  `apps/jian/src-tauri/src/{main.rs,lib.rs}` (no gateway thread, no gateway stop; the host itself
  calls `jian_webview::browser(..)` on the thread of the windows, which `gateway.rs:28` did, keeps
  what it returns for D13, and still ends the pages with `jian_webview::end()` on `RunEvent::Exit`;
  own `tracing` init instead of `jian_server_bin::desktop::init_observability`), `apps/jian/src-tauri/src/path.rs`
  (the app's data folder from Tauri instead of `jian_server_bin::desktop::default_data_dir`),
  `apps/jian/src-tauri/src/computer.rs` (only the helper entry and the TCC prompts stay; the
  `Computer` handed to a gateway goes)
- Modify: `apps/jian/src-tauri/tauri.conf.json` (CSP: drop `127.0.0.1:4410`, add `ws: wss:`),
  `apps/jian/src/hooks/useGatewayConnection.ts` (drop `LOCAL_GATEWAY_URL`)
- Modify: `skills/builtin/about-jian.md` (line 91: the app no longer runs agents; 95, the browser,
  changes in D13; 62 and 111 change in D8), `skills/builtin/coding.md:12`
- Test: the host's existing tests; the panel's browser stories stay with the browser panel.
  Until D13 nothing feeds the panel an agent's page (the in-process gateway that did is gone):
  D13 restores it.

- [ ] **Step 1: Delete and fix the build** until `cargo check -p jian-app --all-targets --locked`
  passes (on macOS: `--target aarch64-apple-darwin`, since `browser.rs` and `jian-webview`'s
  panel are macOS only) and `rg -n 'jian_server_bin::desktop|run_desktop_gateway' apps` prints
  nothing. `rg -n 'jian_webview' apps` finds only `browser.rs` and the host's own
  `jian_webview::browser(..)` and `end()` calls.
- [ ] **Step 2: Write the test** `the_app_starts_with_no_listener_on_4410` (start the host's
  setup without a window and check nothing binds a TCP port) in `apps/jian/src-tauri/src/lib.rs`
  tests, if the setup can run headless; otherwise say so in the commit and check it by hand.
- [ ] **Step 3: Update the skills** named above.
- [ ] **Step 4: Run** the standard gate (host, panel, `cargo check --workspace`), then by hand:
  the app opens on Welcome, signs in, and shows the remote gateway's agents.
- [ ] **Step 5: Commit** `feat(desktop)!: the app no longer embeds a gateway`.

### Task D6: Remove the `local` edition

Depends on D5 and D7.

**Files:**
- Modify: `crates/jian-server/Cargo.toml` (drop `local`, `computer-use` and their comments;
  `jian-remote` stays only under `test-support`), `bins/jian-server/Cargo.toml` (drop `local`,
  `computer-use` and the comment at line 9)
- Modify: the `cfg(feature = "computer-use")` items (spec: 22 hits in 6 files) and the
  in-process half of `machines/computer_tools.rs`; `crates/jian-server/tests/computer.rs` keeps
  only the hub cases of D7
- Modify: every file of spec § "The `local` edition in `jian-server` and `bins/jian`": `http/router.rs`
  (the origin guard), `settings.rs` and `lib.rs` (`LocalOwnerToken`), `http/auth.rs` (the loopback
  owner), `http.rs` and `crates/jian-protocol/src/health.rs` (`GatewayMode` and `mode` go),
  `connectors/plugin_connect.rs` and its tests (`desktop_origin`), `machines/exec.rs:69`
  (`in_front` becomes `false`, the server value), `testing.rs`
- Modify: `crates/jian-server/src/runs/working.rs` (delete `Working`/`Ended` and their watches),
  their feeders in `runs/run_job.rs`, `runs/run_job/turn.rs`, `channels/hub/hold.rs`,
  `settings.rs`, and the re-export at `lib.rs:129`
- Modify: `bins/jian-server/src/desktop.rs` (delete `run_desktop_gateway` and the desktop-only
  items; rename the module `lifecycle.rs`), `bins/jian-server/src/{lib.rs,main.rs}` (doc comments,
  the module name)
- Modify: `bins/jian-server/src/browser_flags.rs` (drop `own`, `with_own` and its test: the web
  view no longer enters the gateway; D13 gives it to the worker), `crates/jian-browser/src/lib.rs:13`
  (the doc says the web view serves the gateway; it serves the machine link). `jian-webview` and
  `apps/jian/src-tauri/src/browser.rs` are not touched.
- Modify: `apps/jian/src/platform/gatewayApi.ts:89` and `components/settings/McpPage.tsx` (no
  `mode`), `packages/protocol` (regenerated)
- Modify: `.github/workflows/rust.yml` (drop the two local steps at 139–143 and the comment at
  110; macOS and Windows run clippy and tests for `jian-app`, `jian-remote`, `jian-computer-use` and, on macOS, `jian-webview`), `Makefile` (drop `rust-local`, lines 8 and 58–60), `README.md:24`
- Test: `crates/jian-server/tests/gateway/editions.rs` (drop the local cases at 5 and 235 and the
  `tauri://localhost` cases that only the guard needed; keep the CORS cases for every edition),
  `tests/gateway/isolation.rs:604`

- [ ] **Step 1: Delete** in the order above until
  `rg -n 'feature = "local"|feature = "computer-use"|LocalOwnerToken|local_owner_token|GatewayMode|run_desktop_gateway|WorkingWatch|EndedWatch|with_own' crates bins apps packages`
  prints nothing, and `rg -l 'jian_webview|jian-webview' crates bins apps` still lists the web
  view's crate and its host (it stays).
- [ ] **Step 2: Keep or add the tests:** `the_packaged_app_origin_is_allowed_by_cors_in_every_edition`
  (moved from the local cases), `a_loopback_caller_without_a_token_is_refused` (the old local
  exception is gone), `health_reports_status_and_database_only`.
- [ ] **Step 3: Run** the standard gate, the default and the `cloud` builds, `make rust-editions`
  and `make protocol-check`.
- [ ] **Step 4: Commit** `refactor(server)!: remove the local edition`.

### Task D7: The `computer` tool on a remote machine

No dependency; runs in parallel with D1–D4.

**Files:**
- Modify: `crates/jian-server/src/machines/computer_tools.rs` (without a host `Computer`,
  actions go to the conversation's machine as `TaskSpec::Computer` through the hub; the seat,
  the interrupt and the result text for the model are shared by both paths),
  `crates/jian-server/src/machines/exec/hub_machine.rs` (send a computer task and wait for its
  result), `crates/jian-server/src/machines.rs` (the module builds under `machines` too),
  `crates/jian-server/src/runs/run_job.rs` (the tool is offered when the conversation's machine
  advertises `computer-*` and the model reads pictures)
- The in-process path and the `computer-use` feature stay until D6, so the embedded gateway
  keeps its screen until the app drops it.
- Modify: `skills/builtin/about-jian.md:111` (the agent uses the screen of the computer it works
  on, when that computer runs Jian.app or Jian Remote with screen access)
- Test: `crates/jian-server/tests/computer.rs` (rewritten from the in-process `Computer` to a
  fake worker through `jian_testkit`), `tests/gateway/machine_isolation.rs`

- [ ] **Step 1: Write the failing tests:** `a_screenshot_reaches_the_model_from_a_remote_machine`,
  `the_computer_tool_is_not_offered_when_the_machine_has_no_screen`,
  `a_computer_task_never_reaches_another_tenants_machine` (`TwoTenants`),
  `the_run_ending_releases_the_remote_seat`, `a_machine_token_cannot_send_a_computer_task`,
  `an_interrupt_on_the_machine_ends_the_action_with_the_interrupted_code`.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-server computer` and see them fail.
- [ ] **Step 3: Implement.** One computer task per action; the hub already checks the
  capability (`hub.rs:305`); keep `RESULT_BUDGET_BYTES` as it is.
- [ ] **Step 4: Run** the standard gate (default and `cloud`).
- [ ] **Step 5: Commit** `feat(server): agents use the screen of a connected machine`.

### Task D8: Jian Remote inside the app

Depends on D2, D5 and D7.

**Files:**
- Create: `apps/jian/src-tauri/src/machine.rs` (take the `jrm_` token the panel got with
  `IssueMachine` over its socket, keep it in the keychain, run `jian_remote::worker::Worker` with
  `WsTransport`, stop on sign-out and on exit)
- Modify: the panel's session start (`apps/jian/src/App.tsx` or `hooks/useGatewayConnection.ts`):
  when the host has no machine token for this gateway, send `IssueMachine { name: <hostname> }`
  and hand the answer to the host; on sign-out send `RevokeMachine`
- Modify: `apps/jian/src-tauri/Cargo.toml` (add `jian-remote`; `keepawake` stays, moved from the
  tray to the machine),
  `apps/jian/src-tauri/src/{main.rs,lib.rs,tray.rs,computer.rs}` (the helper is the worker's
  `HelperCommand`; Escape stops the worker's computer session; `tray.rs` loses its own
  `keepawake`)
- Modify: `crates/jian-remote/src/worker/tasks.rs` and `crates/jian-remote/src/worker.rs` (count the
  tasks in progress: `start` adds one, the end of the spawned task removes it, for every kind;
  `Worker::busy()` returns a `watch::Receiver<usize>` of that count)
- Create: `apps/jian/src-tauri/src/machine/awake.rs` (a follower on a thread of its own, since on
  Windows the lock belongs to the thread that took it: takes `keepawake` (idle sleep only, as
  `tray.rs:104` does today) when the count goes above 0, and drops it 30 s after it is back to 0;
  the lock is a parameter, so the test counts takes and drops)
- Modify: `crates/jian-remote/src/system.rs:155` (`capabilities()` takes whether this build
  updates itself, so the app does not advertise `update`), `bins/jian-remote/src/run.rs` (passes
  `true`)
- Modify: `apps/jian/src/components/settings/MachinesPage.tsx` (this computer, its permissions)
- Modify: `skills/builtin/about-jian.md:62` (the app's computer is a machine of the home),
  `apps/jian/src-tauri/Info.plist` only if the check in Step 5 asks for a purpose string
- Test: `apps/jian/src-tauri/src/machine/tests.rs`, `apps/jian/src-tauri/src/machine/awake.rs`
  tests, `crates/jian-remote` tests for `capabilities` and for the busy count
- The standalone `bins/jian-remote` is not changed in behaviour: it keeps
  `hold_worker_awake()` for its whole life (`bins/jian-remote/src/run.rs:57`).

- [ ] **Step 1: Write the failing tests:** `registers_once_and_reuses_the_stored_token`,
  `a_refused_machine_token_registers_again_once`, `sign_out_revokes_the_machine_and_clears_its_token`,
  `the_worker_state_lives_in_the_apps_data_folder`, `an_app_build_does_not_advertise_update`, and
  for the wake lock: `the_busy_count_rises_with_a_running_task_and_falls_when_it_ends` (in
  `jian-remote`, for a shell, a files and a computer task), `an_idle_app_holds_no_wake_lock` (a
  connected worker with no task: zero takes), `a_running_task_takes_the_wake_lock_once` (two
  overlapping tasks: one take), `the_wake_lock_is_dropped_30s_after_the_last_task` (paused
  clock), `a_task_inside_the_linger_keeps_the_same_lock`, `sign_out_drops_the_wake_lock`.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-app machine` and
  `-p jian-remote capabilities` and see them fail.
- [ ] **Step 3: Implement** with `WorkerConfig { helper: <the app's executable>, update: None, .. }`
  on the host's tokio runtime, and the awake follower on `Worker::busy()`: no wake lock while the
  app is open and idle, one while any task for this machine runs.
- [ ] **Step 4: Run** the standard gate, and `cargo check -p jian-app --target aarch64-apple-darwin`.
- [ ] **Step 5: By hand, on a signed macOS build:** grant Screen Recording and Accessibility to
  Jian.app, have an agent on the Cloud gateway take a screenshot and click; note what each prompt
  showed and whether a purpose string is read. Check the wake lock with `pmset -g assertions`: no
  "Jian" assertion while the app idles, one during the action, gone about 30 s after it.
- [ ] **Step 6: Commit** `feat(desktop): this computer is a machine of the home`.

### Task D9: Make the remote screenshot fast

Depends on D8. Lucas ruled WebRTC out: the flow stays action → screenshot → look → action, and the
screenshot must not be the bottleneck. The spec's § "Screen control performance" has the seven
changes and the number each must show. Measurement is the proof: a change that does not show its
number is reverted. One commit per change, plus the measurement document.

**Files:**
- Create: `docs/cloud-control-plane/desktop/screen-measurements.md` (baseline, then after each
  change)
- Modify: `crates/jian-remote/src/computer/macos.rs` (change 1), `crates/jian-remote/src/computer/session.rs`
  (2, 4, 6), `crates/jian-remote/src/computer/outcome.rs` (4, 6, 7),
  `crates/jian-computer-use/src/{lib.rs,screenshot.rs,platform.rs}` (2, 3, 5),
  `crates/jian-protocol/src/machine/computer.rs` (`ComputerTask.after`, `ComputerOutcome.unchanged`),
  `crates/jian-server/src/machines/computer_tools.rs` (4, 6: the result of an action carries the
  picture; the text says when the screen did not change), `crates/jian-remote/src/transport/ws.rs`
  and `crates/jian-server/src/machines/worker_ws.rs` (7)
- Test: `crates/jian-remote/src/computer/tests.rs`, `crates/jian-computer-use/src/screenshot.rs`
  tests, `crates/jian-server/tests/computer.rs`, `crates/jian-server/tests/gateway/machine_isolation.rs`

- [ ] **Step 1: Instrument and take the baseline.** Add the spans and fields of the spec
  (`prepare_ms`, `capture_ms`, `encode_ms`, `settle_ms`, JPEG bytes, wire bytes, worker↔gateway RTT,
  gateway task time, model call time, model turns per step) with the existing `tracing`; no new
  telemetry. On a signed build against the Cloud gateway, run 50 steps of a real task and write the
  medians and the 90th percentiles in `screen-measurements.md`. Commit `docs(desktop): remote
  screenshot baseline`.
- [ ] **Step 2: Change 1, probe less.** Test first:
  `prepare_probes_the_session_only_when_the_cached_state_is_not_unlocked` (a helper stub that counts
  its starts: ten actions on an unlocked screen start it once per cache window, not ten times; a
  locked answer forces the next probe). Then change `macos::prepare` (`ui_state(helper, false)` first,
  forced only when the answer is not `Unlocked`). Commit `perf(remote): do not start the helper to
  probe the session on every action`.
- [ ] **Step 3: Change 2, one helper request per screenshot.** Test first:
  `a_screenshot_is_one_helper_request` (the stub helper counts requests) and
  `the_screenshot_reply_carries_the_geometry`. The helper's `screenshot` reply gains the geometry
  fields `geometry` has; `session.rs` stops sending `geometry`. Commit
  `perf(remote): read the geometry with the screenshot`.
- [ ] **Step 4: Change 3, capture once the screen settles.** Tests first, with a fake platform whose
  frames change for a while: `the_screenshot_waits_until_two_frames_in_a_row_match`,
  `the_wait_never_passes_the_settle_limit` (a screen that never stops moving is captured at the
  limit), `a_zero_settle_captures_at_once`. `Request::Screenshot` takes `settle_ms`; the helper
  compares a small thumbnail between captures, at an interval of 50 ms or the cost of a capture if
  that is longer, up to 600 ms. Commit `perf(computer-use): capture the screenshot once the screen
  settles`.
- [ ] **Step 5: Change 4, the picture comes back with the action.** Tests first:
  `an_action_with_after_returns_the_settled_picture_in_the_same_task` (worker),
  `an_action_after_picture_clears_the_look_again_mark` (a following action is not refused
  `screen_changed`), `the_computer_tool_returns_the_picture_with_the_action` and
  `a_worker_that_ignores_after_makes_the_tool_ask_for_a_screenshot` (gateway, fake worker through
  `jian_testkit`), `an_after_picture_never_reaches_another_tenants_run` (`TwoTenants`). Add
  `ComputerTask.after` (`#[serde(default)]`, so an older worker ignores it), the worker's
  after-picture, and the tool's use of it for click, type, key, scroll and drag; `make
  protocol-gen`. Commit `perf(server): an action returns the screenshot that follows it`.
- [ ] **Step 6: Change 5, compress.** Take the tries of `screenshot.rs:27-30` down to the smallest
  width and quality at which the 50-step task still succeeds as in the baseline (record each try
  and its result in the measurement document). The existing test stays and is updated to the new
  tries. Commit `perf(computer-use): send a smaller screenshot`.
- [ ] **Step 7: Change 6, an unchanged screen sends no picture.** Tests first:
  `an_identical_picture_after_an_action_is_answered_unchanged_with_no_bytes`,
  `an_explicit_screenshot_always_sends_its_picture`,
  `a_changed_screen_sends_its_picture` and `the_tool_tells_the_model_the_screen_did_not_change`.
  The worker keeps a hash of the last JPEG per seat; `ComputerOutcome.unchanged`; `make
  protocol-gen`. Commit `perf(remote): do not send a screenshot of a screen that did not change`.
- [ ] **Step 8: Change 7, the JPEG as a binary frame.** Take the numbers after 2–7 first; keep this
  change only if the upload is still at least 15% of the capture-to-gateway time, and say so in
  the document either way. Tests first:
  `a_binary_screenshot_frame_round_trips_within_the_frame_limit`,
  `a_binary_frame_for_a_task_the_machine_does_not_own_is_dropped` (`TwoTenants`: a frame never
  reaches another tenant's task), `a_machine_that_sends_no_binary_frame_still_works` (the base64
  path stays for an older worker). Commit `perf(remote): send the screenshot as a binary frame`.
- [ ] **Step 9: Measure again and write it down.** The same 50 steps; fill the table (before,
  after each change, final). The whole must show: the median time from "action sent" to "the
  picture is in the model's hands" at least halves, and a step costs one model turn, not two. Put
  the numbers in the release note. Commit `docs(desktop): remote screenshot measurements`.
- [ ] **Step 10: Run** the standard gate for each commit (default and `cloud` builds,
  `make protocol-check`). The numbers themselves need a signed macOS build and a Cloud gateway:
  they are not measured on CI.

### Task D10: Devices and machines

Depends on D2. No G dependency: it lists what the gateway already has.

**Files:**
- Modify: `crates/jian-store/src/devices.rs` (`list_devices(&TenantCtx, cursor, limit)`),
  `crates/jian-protocol/src/client/request.rs` (`ListDevices { cursor, limit }` and its
  `Devices(Page<DeviceSummary>)` answer), `crates/jian-server/src/events/client_ws/requests.rs`
  (owner-only, like `ListMachines`)
- Modify: `apps/jian/src/components/settings/MachinesPage.tsx` (titled "Devices and machines":
  machines, this computer marked, phones with "Remove"), `apps/jian/src/platform/machinesApi.ts`
- Test: `crates/jian-store/tests/devices.rs` (new), `crates/jian-server/tests/gateway/machines.rs`,
  `apps/jian/src/components/settings/MachinesPage.stories.tsx`

- [ ] **Step 1: Write the failing tests:** `list_devices_pages_in_creation_order`,
  `list_devices_never_returns_another_tenants_phones` (`TwoTenants`),
  `a_machine_token_cannot_list_devices`, and the stories `MachinesWithThisComputer`,
  `MachinesWithPhones`, `MachinesEmpty`.
- [ ] **Step 2: Implement**, `make protocol-gen`.
- [ ] **Step 3: Run** the standard gate and `make protocol-check`.
- [ ] **Step 4: Commit** `feat(desktop): devices and machines`.

### Task D11: Official integrations through the relay

Depends on G1.2 (`POST /v1/plugins/{plugin}/connect` and `…/connect/finish`) and G3.3 (the
gateway's relay client). Until both are merged this task does not start.

**Files:**
- Modify: `crates/jian-protocol/src/health.rs` and `crates/jian-server/src/http.rs` (`relay: bool`
  in `GatewayHealth`, true when a relay key is configured and the link is up)
- Create: `apps/jian/src/components/settings/IntegrationsPage.tsx` and its stories
- Modify: `apps/jian/src/components/settings/Settings.tsx` (the page, shown only when `relay`),
  `apps/jian/src/platform/pluginsApi.ts` (connect and finish), `apps/jian/src-tauri/src/login.rs`
  (the loopback listener reused as the `return_to` of a connect)
- Test: `crates/jian-server/tests/gateway/plugin_connect.rs`, the page's stories

- [ ] **Step 1: Write the failing tests:** `health_reports_relay_only_with_a_live_link`,
  `a_connect_from_the_app_returns_to_its_loopback_listener`, the stories `IntegrationsHidden`
  (no relay), `IntegrationsList`, `IntegrationsConnecting`.
- [ ] **Step 2: Implement**, `make protocol-gen`.
- [ ] **Step 3: Run** the standard gate and `make protocol-check`; by hand, connect GitHub against a
  gateway with a relay key.
- [ ] **Step 4: Commit** `feat(desktop): connect official integrations`.

### Task D12: Pair a phone

Depends on G5.1–G5.3 (`POST /v1/phones/pairing` → `PairingOffer`). Until G5.3 is merged this
task does not start.

**Files:**
- Modify: `crates/jian-protocol/src/health.rs` and `crates/jian-server/src/http.rs` (`phones:
  bool`, true where the tunnel routes are served)
- Create: `apps/jian/src/components/settings/PairPhoneDialog.tsx` and its stories (a QR of the
  offer, refreshed at `expires_at`)
- Modify: `apps/jian/src/components/settings/MachinesPage.tsx` ("Pair a phone", shown only when
  `phones`); the QR is drawn with `qrcode.react`, already in `apps/jian/package.json:33`
- Test: the dialog's stories

- [ ] **Step 1: Write the failing tests:** `health_reports_phones_only_where_the_tunnel_is_served`,
  stories `PairPhoneHidden`, `PairPhoneOffer`, `PairPhoneExpired` (refreshes once, then asks).
- [ ] **Step 2: Implement.** The secret is only drawn; it never reaches a log, `appStore` or the
  host.
- [ ] **Step 3: Run** the standard gate and `make protocol-check`; by hand, pair a phone build
  against the Cloud.
- [ ] **Step 4: Commit** `feat(desktop): pair a phone`.

### Task D13: The integrated browser through the machine link

Depends on D8 (the worker in the app) and D5 (the host creates the web view), and mirrors D7 (the
hub path). The integrated browser stays in the app (`jian-webview`, `browser.rs`); the remote agent
drives it through the machine link, like computer use. Spec § "The integrated browser through the
machine link".

**Files:**
- Modify: `crates/jian-protocol/src/machine.rs` (`CAP_BROWSER = "browser"` beside `CAP_COMPUTER_*`),
  `crates/jian-protocol/src/machine/task.rs` (`TaskSpec::Browser(BrowserTask)`, its `kind()`, and
  `TaskResult` carrying the answer), a new `crates/jian-protocol/src/machine/browser.rs` for
  `BrowserTask` and its answer: one operation per method of `jian_browser::Browser` and `Session`
  (open by name, front, navigate, page, evaluate, input, text, screenshot, pdf, dress, leave, rest,
  follow, close), a page named by the id `open` answers; then `make protocol-gen`
- Modify: `crates/jian-remote/Cargo.toml` (`jian-browser`, traits only),
  `crates/jian-remote/src/worker.rs` (`WorkerConfig.browser: Option<Arc<dyn jian_browser::Browser>>`;
  `capabilities()` lists `CAP_BROWSER` only when it is set), `crates/jian-remote/src/worker/tasks.rs`
  (run a `TaskSpec::Browser` on it, under the task's time limit and cancel, and count it as a task
  for the wake lock), a new `crates/jian-remote/src/browser.rs` (the pages a machine holds, by id)
- Modify: `crates/jian-server/src/machines/hub.rs:305` (`can_run`: a browser task needs
  `browser`), a new `crates/jian-server/src/machines/exec/browser_machine.rs` (`MachineBrowser`:
  implements `jian_browser::Browser` over the hub for the conversation's machine; its sessions
  implement `Evaluates::evaluate` as a browser task), `crates/jian-server/src/runs/run_job/tools.rs`
  (the run's `Sessions` is built over `MachineBrowser` when the conversation's machine advertises
  `browser`, and over the gateway's own engine as now otherwise),
  `crates/jian-server/src/machines/browser_tools.rs` (the module doc: the page may be on the
  person's computer)
- Modify, **macOS only; does not build on Linux or in this sandbox**:
  `apps/jian/src-tauri/src/machine.rs` (pass the host's `jian_webview::browser(..)` to
  `WorkerConfig.browser`; none elsewhere), `apps/jian/src-tauri/src/browser.rs` (the pages a
  remote task opens are the ones the panel shows, as the in-process ones were; `front` works)
- Modify: `skills/builtin/about-jian.md:95` (in the desktop app an agent reads pages with the
  system's own browser, WebKit on macOS, which the person sees; a remote agent drives it through
  the machine link when the conversation's machine is this computer), and the line that says which
  machines advertise what, if there is one
- Test: `crates/jian-protocol` (round trip of each operation), `crates/jian-remote/src/browser.rs`
  tests with a fake `Browser`, `crates/jian-server/tests/browser_machine.rs` (new, a fake worker
  through `jian_testkit`), `crates/jian-server/tests/gateway/machine_isolation.rs`

- [ ] **Step 1: Write the failing tests:**
  `a_browser_task_round_trips_every_operation` (protocol),
  `a_worker_with_no_browser_does_not_advertise_it`,
  `a_browser_task_runs_on_the_workers_browser_and_answers` (fake `Browser`),
  `a_page_opened_by_a_task_is_closed_by_close_and_by_the_machine_going_away`,
  `the_browser_tools_read_a_page_on_the_machine` (the run's `browser_open` and `browser_read` go to
  the fake worker, not to the gateway's engine),
  `the_browser_tools_use_the_gateways_engine_when_the_machine_has_no_browser`,
  `a_browser_task_never_reaches_another_tenants_machine` (`TwoTenants`),
  `a_machine_token_cannot_send_a_browser_task`,
  `the_pages_of_two_conversations_do_not_share_a_page_on_one_machine`,
  `a_browser_task_counts_for_the_wake_lock` (busy count of D8).
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-protocol -p jian-remote -p jian-server browser`
  and see them fail.
- [ ] **Step 3: Implement** the protocol, the worker side and the gateway side above, then the host
  wiring. Read what the traits already say about pages (named by `agent/thread`, closed after 10
  idle minutes by `Sessions`) and keep that: the machine's pages are closed by `close`, by the
  gateway's idle close (a `close` task) and when the worker's socket goes away.
- [ ] **Step 4: Run** the standard gate (default and `cloud` builds; `make protocol-check`). The host
  and `jian-webview` parts (`apps/jian/src-tauri/src/{machine,browser}.rs`) need a Mac:
  `cargo check -p jian-app --target aarch64-apple-darwin` and `cargo clippy -p jian-app
  --all-targets --locked -- -D warnings` there. Report them as not run elsewhere.
- [ ] **Step 5: By hand, on a Mac with the app signed in to a Cloud gateway:** set the
  conversation's machine to this computer, ask the agent to open a page and read it; see it in the
  app's browser panel, move it by hand, and ask the agent to go on from where the person left it;
  check with `pmset -g assertions` that the wake lock is held only while the agent acts.
- [ ] **Step 6: Commit** `feat(desktop): the integrated browser is driven through the machine
  link`.

## Decisions from Lucas (2026-12-03)

1. **WebRTC: out.** The flow stays action → screenshot → look → action; D9 makes the screenshot
   fast (measured, then optimized and compressed).
2. **No import of the desktop v2 data:** v2 never shipped; D5 ignores the embedded gateway's data
   folder.
3. **Session: he wants a refresh.** A separate jian-cloud issue, outside Part D; D2 and D3 keep the
   refresh token in the keychain with the session, and the app uses it when it exists.
4. **The integrated browser stays** (`jian-webview`, `browser.rs`); the remote agent drives it
   through the machine link, like computer use (D13).
5. **The Mac is awake only while a task for this machine runs** (computer use, command, browser),
   not the whole time the app is open (D8).
