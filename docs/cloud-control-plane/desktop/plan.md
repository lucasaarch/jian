# Part D: the desktop app as a Cloud client — implementation plan

Status: draft, waiting for Lucas's approval

> **For agentic workers:** one task is one commit. Steps use checkbox (`- [ ]`) syntax for
> tracking. Read `docs/cloud-control-plane/desktop/spec.md` first; its decisions and Lucas's
> answers to its open questions are binding.

**Goal:** the app (`apps/jian`, Tauri host `apps/jian/src-tauri`, package `jian-app`) embeds no
gateway. It signs in to the Cloud (PKCE, a `js_` session) or to an own server (URL plus
`JIAN_API_TOKEN`), keeps the credential in the OS keychain, runs Jian Remote as a library so this
computer is a machine of the tenant, and the `local` edition leaves `jian-server`.

**Architecture:** first the panel learns to send a token (D1), then the host keeps one and gets it
(D2, D3). The tray and notices move off the in-process gateway (D4), which then leaves the app
(D5) and the server (D6). In parallel the gateway learns to drive a remote screen (D7), which the
embedded worker (D8) then serves. D9 measures the screen path. D10–D12 are the new screens; D11
and D12 wait for G3.3 and G5.3.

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
- Commits are conventional, one per task, with no AI attribution.

## Order and parallelism

```text
D1 ─▶ D2 ─▶ D3 ─┐
                ├─▶ D5 ─┬─▶ D6
D4 ─────────────┘        └─▶ D8 ─▶ D9
D7 ────────────────────────▶ D6, D8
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
- D10 needs only D2. D11 and D12 are written now but wait for their G tasks.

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
  after a set), and the stories `WelcomeSignedOut`, `WelcomeOwnServerForm`,
  `WelcomeOwnServerRefused` with play functions.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-app session` and see them fail.
- [ ] **Step 3: Implement** `session.rs`: service `app.usejian.desktop`, one entry `panel`
  holding `{ kind, gateway_url, token, expires_at }` as JSON; `session_set_own` checks the URL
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
- [ ] **Step 4: Run** the standard gate, then by hand against a local jian-cloud
  (`JIAN_CLOUD_URL=http://127.0.0.1:<port>` at build): sign in, see the panel load, quit and
  reopen without signing in again.
- [ ] **Step 5: Commit** `feat(desktop): sign in to the Cloud with PKCE`.

### Task D4: The tray and notices from the client socket

No dependency. Works against the embedded gateway too, so it can land before D5.

**Files:**
- Modify: `apps/jian/src-tauri/src/tray.rs` ("N agents are working" from a count the panel
  sends; `keepawake` stays until D8), `apps/jian/src-tauri/src/notices.rs` (an ended run arrives as a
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
- Delete: `apps/jian/src-tauri/src/gateway.rs`, `apps/jian/src-tauri/src/browser.rs`,
  `crates/jian-webview/` (16 files)
- Modify: `apps/jian/src-tauri/Cargo.toml` (drop `jian-server-bin` with `features = ["local"]`
  and `jian-webview`), `Cargo.toml` (drop the `jian-webview` workspace dependency, line 68),
  `apps/jian/src-tauri/src/{main.rs,lib.rs}` (no gateway thread, no `RunEvent::Exit` stop, own
  `tracing` init instead of `jian_server_bin::desktop::init_observability`), `apps/jian/src-tauri/src/path.rs`
  (the app's data folder from Tauri instead of `jian_server_bin::desktop::default_data_dir`),
  `apps/jian/src-tauri/src/computer.rs` (only the helper entry and the TCC prompts stay; the
  `Computer` handed to a gateway goes)
- Modify: `apps/jian/src-tauri/tauri.conf.json` (CSP: drop `127.0.0.1:4410`, add `ws: wss:`),
  `apps/jian/src/hooks/useGatewayConnection.ts` (drop `LOCAL_GATEWAY_URL`), the panel's browser
  panel commands (`apps/jian/src/platform/desktop.ts`) and the components that called them
- Modify: `skills/builtin/about-jian.md` (lines 91, 95: the app no longer runs agents or a
  browser; 62 and 111 change in D8), `skills/builtin/coding.md:12`
- Test: the host's existing tests; the panel's stories that used the browser panel are removed
  with it

- [ ] **Step 1: Delete and fix the build** until `cargo check -p jian-app --all-targets --locked`
  passes and `rg -n 'jian_server_bin::desktop|jian_webview|run_desktop_gateway' apps` prints nothing.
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
- Modify: `apps/jian/src/platform/gatewayApi.ts:89` and `components/settings/McpPage.tsx` (no
  `mode`), `packages/protocol` (regenerated)
- Modify: `.github/workflows/rust.yml` (drop the two local steps at 139–143 and the comment at
  110; macOS and Windows run clippy and tests for `jian-app`, `jian-remote` and
  `jian-computer-use`), `Makefile` (drop `rust-local`, lines 8 and 58–60), `README.md:24`
- Test: `crates/jian-server/tests/gateway/editions.rs` (drop the local cases at 5 and 235 and the
  `tauri://localhost` cases that only the guard needed; keep the CORS cases for every edition),
  `tests/gateway/isolation.rs:604`

- [ ] **Step 1: Delete** in the order above until
  `rg -n 'feature = "local"|feature = "computer-use"|LocalOwnerToken|local_owner_token|GatewayMode|run_desktop_gateway|WorkingWatch|EndedWatch' crates bins apps packages`
  prints nothing.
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
- Modify: `apps/jian/src-tauri/Cargo.toml` (add `jian-remote`; drop `keepawake`),
  `apps/jian/src-tauri/src/{main.rs,lib.rs,tray.rs,computer.rs}` (the helper is the worker's
  `HelperCommand`; Escape stops the worker's computer session)
- Modify: `crates/jian-remote/src/system.rs:155` (`capabilities()` takes whether this build
  updates itself, so the app does not advertise `update`), `bins/jian-remote/src/run.rs` (passes
  `true`)
- Modify: `apps/jian/src/components/settings/MachinesPage.tsx` (this computer, its permissions)
- Modify: `skills/builtin/about-jian.md:62` (the app's computer is a machine of the home),
  `apps/jian/src-tauri/Info.plist` only if the check in Step 5 asks for a purpose string
- Test: `apps/jian/src-tauri/src/machine/tests.rs`, `crates/jian-remote` tests for
  `capabilities`

- [ ] **Step 1: Write the failing tests:** `registers_once_and_reuses_the_stored_token`,
  `a_refused_machine_token_registers_again_once`, `sign_out_revokes_the_machine_and_clears_its_token`,
  `the_worker_state_lives_in_the_apps_data_folder`, `an_app_build_does_not_advertise_update`.
- [ ] **Step 2: Run** `cargo nextest run --locked -p jian-app machine` and
  `-p jian-remote capabilities` and see them fail.
- [ ] **Step 3: Implement** with `WorkerConfig { helper: <the app's executable>, update: None, .. }`
  on the host's tokio runtime, and `hold_worker_awake()` while the worker runs.
- [ ] **Step 4: Run** the standard gate, and `cargo check -p jian-app --target aarch64-apple-darwin`.
- [ ] **Step 5: By hand, on a signed macOS build:** grant Screen Recording and Accessibility to
  Jian.app, have an agent on the Cloud gateway take a screenshot and click; note what each prompt
  showed and whether a purpose string is read.
- [ ] **Step 6: Commit** `feat(desktop): this computer is a machine of the home`.

### Task D9: Measure the remote screen

Depends on D8. Writes numbers, not code, unless they ask for it.

**Files:**
- Create: `docs/cloud-control-plane/desktop/screen-measurements.md`
- Modify, only if the numbers ask for it: `crates/jian-remote/src/computer/session.rs` and
  `crates/jian-server/src/machines/worker_ws.rs` (binary frames for the JPEG)

- [ ] **Step 1: Measure** 50 steps of a real task on a signed build against the Cloud: capture
  time, encode time, bytes on the wire, worker↔gateway RTT, model call time, per step. Log them
  with the existing `tracing` spans; no new telemetry.
- [ ] **Step 2: Decide** by the spec's rule: if capture-to-gateway is under 20% of a step, stop
  here. Otherwise send the JPEG as a binary frame, with the test
  `a_binary_screenshot_frame_round_trips_within_the_frame_limit`, and measure again.
- [ ] **Step 3: Commit** `docs(desktop): remote screen measurements` (or `perf(remote): …`).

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

## Open questions for Lucas

The same as the spec's, because each one changes a task:

1. **Screen: WebRTC now or never?** The plan has none: D7 and D8 keep the per-action screenshot,
   and D9 measures before any change. Approve, or add a live view for the person to Part D?
2. **Data already on the desktop.** D5 leaves the embedded gateway's Postgres in the data folder
   unread. Does Part D owe the one-time import of jian-cloud spec § 9.3 (a task between D3 and
   D5), or has no v2 desktop shipped, so there is nothing to carry?
3. **Sessions expire after 30 days, with no refresh.** D3 signs in again on a `401`. Is that
   enough, or does jian-cloud need a refresh first?
4. **The agent's browser in the app goes** (D5 deletes `browser.rs` and `crates/jian-webview`).
   Accept losing that view?
5. **The Mac stays awake while the app runs** (D8, as the standalone Jian Remote). Accept, or only
   while a task for this machine runs?
