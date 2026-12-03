# Rust core

The Rust side of Jian: `crates/` holds libraries, `bins/` the programs that wire them. One
Cargo workspace at the repository root. `apps/` and `packages/` are the Node product and are not
touched from here; `packages/remote-core/native` is a workspace member only to share the lockfile.

The rules are in code, so the tools say when one is broken: lints in `[workspace.lints]`,
formatting in `rustfmt.toml`, tests-may-unwrap in `clippy.toml`, licenses and advisories in
`deny.toml`. `make rust-check` runs them all.

Tests run with nextest (`.config/nextest.toml`). Its default profile, the one of `cargo nextest
run` and `make rust-check`, leaves out a short list of slow tests, each measured and named there;
the `ci` profile runs every test, as CI does (`make rust-check-full`, or `--profile ci`). A filter
with `-E` is intersected with the default one, so a slow test is only found with `--profile ci`.
A test that takes over ~20 s on its own joins that list, with its time.

## Boundaries

- A crate talks to another only through its public types and traits. `jian-core` does no IO: no
  files, network, clock, environment or process. It takes what it needs through traits.
- Binaries wire; libraries do not. A `bins/` crate reads the environment and arguments, builds
  each library's typed config struct and passes it in. A library never reads configuration from
  the environment. The one exception is `jian-remote` handing the machine's own environment
  (`PATH`, `DISPLAY`, git variables) on to the commands and tools it runs for the user.
- A home (a tenant) has one person, its owner. The gateway knows tenants and tokens (`owner`,
  `session`, `machine`, `device`), never accounts, members, roles or invitations: who a person is
  lives in the Cloud's control plane. Nothing is scoped to one person, so do not add per-person
  columns, grants or visibility rules; sharing with the outside world is a public artifact link.
- An id that crosses a crate is a newtype (`TaskId`, `ForwardId`), never a bare `String`. A state
  is an enum, not a bool.

## Errors

- Libraries: one `thiserror` enum per crate, variants carry context. No `Result<_, String>` in a
  public API. A message for a person or the gateway comes from the error's `Display`.
- `anyhow` only in `bins/`, with `.context(..)` at each step.
- No `unwrap`, `expect` or `panic!` outside tests (denied by clippy). Tests may.
  A constant pattern that cannot fail may carry `#[allow(clippy::expect_used, reason = "..")]`.

## Code

- `unsafe_code` is forbidden. `jian-computer-use` alone talks to the OS through FFI and allows
  it; every `unsafe` block there has a `// SAFETY:` comment, enforced by
  `undocumented_unsafe_blocks`. Prefer a safe wrapper (`rustix`) over a new `unsafe`.
- Logs: `tracing`, never `println!` or `eprintln!` in a library. A binary may print: that is the
  user's interface. Never log a secret or a token.
- Secrets (provider keys, tokens, channel credentials) are stored only through
  `Database::vault`, never in a plain column, and held in memory as `jian_store::secrets::Secret`
  (redacted `Debug`, wiped on drop). Key material and secret text never reach a log, an error or
  a `{:?}`.
- Modules stay near 400 lines. `foo.rs` beside `foo/`, never `mod.rs`. Names say the domain: no
  `utils` or `helpers`.
- Dependencies: the version is written once, in `[workspace.dependencies]`; a crate says
  `name.workspace = true`. Every crate sets `[lints] workspace = true`.

## Docs and comments

- Every crate opens with `//!`: its role, what it does not do, who it talks to. Every `pub` item
  has `///` (`missing_docs` is denied). `cargo doc` runs with `-D warnings`.
- Comments say why: the rule, the invariant, the unit, the trap. Not what the line does.

## Tests

- Integration tests live in `tests/` and use the public API. No test that mirrors the
  implementation or counts internal calls. Behaviour changes need a test; a refactor keeps the
  ones there.
- Code for macOS and Windows is checked from Linux with
  `cargo check -p jian-computer-use --target aarch64-apple-darwin` (and
  `x86_64-pc-windows-msvc`). Keep changes there small.

### Tenant isolation

Tenant B sees and changes nothing of tenant A. Every new HTTP route, WebSocket request or event
topic, worker message, job kind and store table gets a test that runs the operation as A on B's
data and as B on A's, and shows it finds nothing and changes nothing.

- `jian-testkit` is the fixture: `TwoTenants::seed(&db)` gives two tenants with an owner token,
  machine, device, secret and queued job each, and `crossings()` yields (actor, victim) both ways.
  It is a dev-only crate (`publish = false`, under `[dev-dependencies]` only): never a normal
  dependency. A kind of data the core starts storing (sandbox files, a new kind of token) is
  added to `Side` there, so every existing test loop covers it.
- Examples: `jian-store/tests/isolation.rs` (role, tokens, secrets, jobs),
  `jian-server/tests/gateway/isolation.rs` (HTTP, WS, events, workers),
  `jian-server/tests/jobs.rs` (a handler runs as its own tenant).
- Guards fail when something is added without a test: the gateway's `ROUTES` and `ROUTE_TESTS`
  tables, the exhaustive matches on `ClientRequest`, `Topic` and `WorkerMessage` (no wildcard arm,
  so a new variant does not compile), and `jian_testkit::coverage::JOB_KINDS` against the binary's
  registry. Axum cannot list its routes, so a new route is added to `ROUTES` by hand.
- A test names its test: an entry in these tables points at a test that exists, written in the
  same change.

## Migrations

- SQL files in `crates/jian-store/migrations/`: `platform/` once, `tenant/` in the schema of every
  tenant. Embedded in the binary; they apply on start, under a lock, so two gateways take turns.
- Forward only, and immutable once pushed. Never edit, rename, reorder or delete a migration that
  was pushed: sqlx stores each one's checksum and refuses to start on a changed or missing one
  (a test holds this). A mistake is fixed by a new migration. A column or table is dropped in a
  later release than the one that stopped using it.
- A new file takes the next number (`0002_name.sql`). Each tenant's pending migrations run in one
  transaction, so a failure leaves that tenant as it was; do not put `-- no-transaction` in one.
- A query for a tenant goes through `Database::begin(&TenantCtx)`, never the pool. Its SQL is
  written in the store with bound parameters, never assembled from user or model text.
- Tenants migrate in parallel under the one lock; one that fails stays at its old version and is
  refused by `Database::tenant`/`begin` (behind or ahead of the binary) until `migrate` finishes
  it. A binary logs that and serves the others; only a platform failure stops the start.
