# Jian Cloud Control Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Jian Cloud control plane (sign-up/sign-in, workspaces, members, Stripe billing that drives gateway quotas, usage page, and the `/connect` hand-off to the Jian app) on top of the gateway's own `jian-store`, plus the small upstream changes in the Jian repo it needs.

**Architecture:** jian-cloud is a Laravel for Rust app (Inertia + React panel inside it) that opens the gateway's Postgres through `jian_store::Database` (a container singleton) for identity, tenants, members, invites, quotas, usage and gateway sessions. Its own tables (users handle, workspaces, billing) are Laravel models. Authentication of the panel is Laravel's (social login + signed links + session guard); the identity it proves is always `platform.accounts`. Stripe is called through the framework HTTP client; webhooks are verified, stored, and processed by a queued job that writes quotas.

**Tech Stack:** Rust 2024, laravel-rust 0.1.4 (Inertia v3, React 19, TypeScript, Tailwind), `jian-store` from `../Jian/jian` (sqlx 0.9.1), Postgres 18, Redis 8, Stripe REST API.

**Spec:** `docs/superpowers/specs/2026-12-01-jian-cloud-control-plane-design.md`

## Global Constraints

- Two repositories. Part A works in `/Volumes/Data/Developer/Jian/jian` on branch `feat/cloud-control-plane`; Part B in `/Volumes/Data/Developer/jian-cloud` on branch `feat/control-plane-v1`. Part B starts after Part A's tasks pass.
- Jian repo rules apply in Part A (`../Jian/jian/AGENTS.md`, `crates/AGENTS.md`): every `pub` item has `///`; no `unwrap`/`expect` outside tests; one `thiserror` enum per crate; modules near 400 lines; every new store function that touches tenant data gets an isolation test using `jian_testkit::TwoTenants`; `make rust-check` passes. **No AI attribution in Jian commits** (no `Co-Authored-By`, no "Generated with").
- jian-cloud rules apply in Part B (`AGENTS.md`, `.agents/skills/*`): consult the laravel-rust 0.1.4 docs (`.agents/skills/writing-laravel-rust-apps/scripts/docs-path.sh`) before using any framework API; CRUD handlers, sub-resource modules instead of custom verbs; model + policy + factory in one file; feature tests with fakes. jian-cloud commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Identity is `platform.accounts`. jian-cloud never writes SQL against `platform` or tenant schemas; it calls `jian_store::Database`. Anything missing becomes a store function in Part A.
- Tenant ids: `[a-z0-9]{1,48}`; jian-cloud generates them as 24 random lowercase alphanumerics.
- Plans: `Free` and `Pro`. Free quotas: `machine_minutes = Some(0)`, `monthly_tokens = None`. Pro: `monthly_tokens = None`, other numbers from config. Billing intervals: monthly and yearly. No trial.
- Members unlimited on every plan; invites on every plan.
- Every workspace route answers **404** (not 403) to an account that is not an active member of that workspace; admin-only actions answer 403 to a non-admin member.
- Product UI text is English.
- Postgres 18 in dev (gateway pins 18.7.0).
- Signup is ordered idempotent steps, not one transaction (spec §7.1): tenant → Free quotas → workspace row → first admin → GitHub link.
- The panel's session is Laravel's, per account; it never stores a gateway `js_` token.

## Review Focus

1. **Stripe webhooks duplicated or out of order** — the final plan must equal Stripe's current subscription state, and a repeated event id does nothing. → tests in Task B8.
2. **A signup interrupted halfway** (tenant with no quotas row, or member with no workspace row) — next sign-in or the daily reconciliation repairs it; a tenant is never left unlimited. → tests in Tasks B3 and B9.
3. **Cross-tenant access** to every workspace route (show, members, invites, billing, usage, connect) — 404 and no side effect. → one test per handler module, Tasks B5–B11.
4. **GitHub email colliding with an existing account** — linked only when GitHub reports the email verified; otherwise refused with a message. → test in Task B4.
5. **Removing the last admin** (demote or disable) — refused, nothing changes. → tests in Tasks A2 and B6.

---

## File Structure

### Part A — `../Jian/jian`

| File | Change |
|---|---|
| `Cargo.toml` (workspace), `crates/jian-store/Cargo.toml`, `bins/jian-server/Cargo.toml` | `postgresql_embedded` behind a new default feature `embedded` of `jian-store` |
| `crates/jian-store/src/database.rs`, `embedded.rs` | `DatabaseSource::Embedded` and the embedded module behind `cfg(feature = "embedded")` |
| `crates/jian-store/src/platform.rs` | `Database::check_platform` |
| `crates/jian-store/src/members.rs` | `account_tenants`, `set_member_role`, last-admin guard |
| `crates/jian-store/src/error.rs` | `StoreError::LastAdmin`, `StoreError::PlatformBehind`, `StoreError::PlatformAhead` |
| `crates/jian-store/tests/members.rs`, `tests/isolation.rs`, `tests/platform.rs` | tests |
| `crates/jian-runtime/src/run/calls.rs`, `tool.rs`, `crates/jian-exec/src/lib.rs` | machine minutes count only gateway (`Cloud`) machines |
| `crates/jian-runtime/tests/run.rs` | tests |

### Part B — `jian-cloud`

| File | Responsibility |
|---|---|
| `compose.yaml`, `docker/postgres-init.sql` | Postgres 18 + test databases |
| `Cargo.toml`, `src/config/jian.rs`, `src/services/jian.rs`, `src/app.rs`, `src/testing.rs`, `.env.example` | `jian_store::Database` singleton and its config |
| `database/migrations/0001_01_01_000000_create_users_table.rs` (rewrite, never deployed), `..._000003_create_workspaces_table.rs`, `..._000004_create_billing_tables.rs` | jian-cloud tables |
| `src/models/user.rs`, `workspace.rs`, `subscription.rs` (with `BillingCustomer`, `StripeEvent`) | models, policies, factories |
| `src/support/plans.rs`, `src/config/plans.rs` | `Plan`, its quotas, effective-plan rule |
| `src/actions/accounts.rs` | `sign_in(Identity)`: find/create account + personal workspace + users row |
| `src/actions/workspaces.rs` | `create`, `ensure_quotas` |
| `src/http/handlers/{login,github_logins,github_callbacks,login_links,sessions}.rs` | auth |
| `src/http/handlers/{workspaces,members,invitations,invitation_resends,invitation_acceptances}.rs` | workspaces & members |
| `src/http/handlers/{billing,checkouts,billing_portals,stripe_webhooks}.rs`, `src/services/stripe.rs`, `src/jobs/sync_subscription.rs` | billing |
| `src/jobs/reconcile_workspaces.rs`, `src/console/mod.rs` | daily reconciliation |
| `src/http/handlers/usage.rs` | usage page |
| `src/http/handlers/{connections,connect_tokens}.rs` | `/connect` hand-off |
| `src/mail/{login_link,invitation}.rs` | mailables |
| `src/http/middleware/{handle_inertia_requests,active_account}.rs` | shared props, disabled accounts |
| `resources/js/layouts/AppLayout.tsx`, `resources/js/pages/{Auth,Workspaces,Members,Billing,Usage,Invitations,Connect,Account}/*.tsx` | panel |
| `tests/*.rs` | one file per handler module / job |

---

# Part A — Jian upstream

### Task A1: `embedded` feature in jian-store

**Files:**
- Modify: `Cargo.toml` (workspace, `postgresql_embedded` stays declared), `crates/jian-store/Cargo.toml`, `crates/jian-store/src/database.rs`, `crates/jian-store/src/lib.rs`, `bins/jian-server/Cargo.toml`, any other crate that uses `DatabaseSource::Embedded` (find with `grep -rn 'DatabaseSource::Embedded\|EmbeddedConfig' crates bins`)

**Interfaces:**
- Produces: `jian-store` features `default = ["embedded"]`, `embedded = ["dep:postgresql_embedded"]`. `DatabaseSource::Embedded`, `EmbeddedConfig` and the embedded module exist only with `embedded`. `jian-store = { default-features = false }` builds with no `postgresql_embedded` (so no `POSTGRESQL_VERSION`/`GITHUB_TOKEN` at build time).

- [ ] **Step 1:** Make `postgresql_embedded` optional in `crates/jian-store/Cargo.toml` and add the two features; gate the embedded code with `#[cfg(feature = "embedded")]`.
- [ ] **Step 2:** Every in-repo dependent that uses the embedded server keeps it (the default feature already does; add `features = ["embedded"]` where a dependent sets `default-features = false`).
- [ ] **Step 3:** Run `cargo check -p jian-store --no-default-features` → compiles; `cargo tree -p jian-store --no-default-features | grep postgresql_embedded` → no output.
- [ ] **Step 4:** Run `make rust-check` → passes.
- [ ] **Step 5:** Commit `feat(store): the embedded Postgres is a feature, so a client of an external one does not build it`.

### Task A2: store functions the control plane needs

**Files:**
- Modify: `crates/jian-store/src/platform.rs`, `crates/jian-store/src/members.rs`, `crates/jian-store/src/error.rs`
- Test: `crates/jian-store/tests/members.rs`, `crates/jian-store/tests/platform.rs` (create if absent), `crates/jian-store/tests/isolation.rs`

**Interfaces:**
- Produces:
  - `Database::check_platform(&self) -> Result<(), StoreError>` — `Ok` when `platform` has exactly the migrations this build embeds; `StoreError::PlatformBehind` / `StoreError::PlatformAhead` otherwise. Runs no migration, takes no lock.
  - `Database::account_tenants(&self, account: &AccountId) -> Result<Vec<(TenantId, Role)>, StoreError>` — active memberships (member and account not disabled), oldest first (same order as `LoginCandidate::tenants`).
  - `Database::set_member_role(&self, ctx: &TenantCtx, account: &AccountId, role: Role) -> Result<Option<Member>, StoreError>` — `None` when no such member; `StoreError::LastAdmin` when it would leave the tenant with no active admin.
  - `Database::disable_member` now also returns `StoreError::LastAdmin` for the last active admin (gateway behavior changes too — intended).

- [ ] **Step 1: Write failing tests** in `tests/members.rs`:

```rust
#[tokio::test]
async fn the_last_admin_cannot_be_demoted_or_disabled() {
    // tenant with one admin A and one member B
    assert!(matches!(db.set_member_role(&ctx, &a, Role::Member).await, Err(StoreError::LastAdmin)));
    assert!(matches!(db.disable_member(&ctx, &a).await, Err(StoreError::LastAdmin)));
    assert_eq!(db.member(&ctx, &a).await?.unwrap().role, Role::Admin);
}

#[tokio::test]
async fn an_admin_can_be_demoted_when_another_admin_remains() {
    // promote B, then demote A
    assert_eq!(db.set_member_role(&ctx, &b, Role::Admin).await?.unwrap().role, Role::Admin);
    assert_eq!(db.set_member_role(&ctx, &a, Role::Member).await?.unwrap().role, Role::Member);
}

#[tokio::test]
async fn account_tenants_lists_active_memberships_oldest_first() {
    // account in t1 (admin) then t2 (member), disabled in t3
    assert_eq!(db.account_tenants(&acc).await?, vec![(t1, Role::Admin), (t2, Role::Member)]);
}
```

  In `tests/platform.rs`: `check_platform_is_ok_after_migrate` (migrate, then `check_platform()` is `Ok`), `check_platform_reports_behind` (open with `with_migrations` carrying one extra platform migration → `PlatformBehind`).
  In `tests/isolation.rs`: add `set_member_role` to the crossings loop — as A on B's member: `Ok(None)`, B's role unchanged.

- [ ] **Step 2:** `cargo test -p jian-store --test members --test platform --test isolation` → FAIL (functions missing).
- [ ] **Step 3:** Implement. The last-admin check and the update run in one platform transaction that locks the tenant's admin rows (`SELECT ... FOR UPDATE`), so two concurrent demotions cannot both pass.
- [ ] **Step 4:** Re-run the tests → PASS. `make rust-check` → passes.
- [ ] **Step 5:** Commit `feat(store): check the platform schema, list an account's workspaces, change a member's role, keep one admin`.

### Task A3: only gateway machines count toward machine minutes

**Files:**
- Modify: `crates/jian-runtime/src/run/calls.rs` (`machine_refusal`), `crates/jian-runtime/src/tool.rs` (machine slot / `machine_ms`), `crates/jian-exec/src/lib.rs` if the executor must report the place kind
- Test: `crates/jian-runtime/tests/run.rs` (next to `a_spent_machine_quota_refuses_machine_tools_without_opening_one_and_light_tools_run`)

**Interfaces:**
- Consumes: `jian_exec::PlaceKind::{Computer, Cloud, Connected}`.
- Produces: behavior only. A run whose machine is a `Connected` place (Jian Remote) is never refused by `check_machine_quota` and never adds to `runs.machine_ms`. `Cloud` (and `Computer`, which a cloud build does not have) behave as today.

- [ ] **Step 1: Write failing tests** in `tests/run.rs`, reusing `limit_machine_minutes(&set, 0)`:
  - `a_connected_machine_runs_code_tools_with_no_machine_minutes` — quota 0, the run's place is a connected machine, a code tool runs, `machine_ms` of the run stays 0/NULL.
  - `a_cloud_machine_is_refused_with_no_machine_minutes` — quota 0, place is the gateway's cloud machine, the tool is refused with the existing "machine minutes used up this month" text and no machine opens.
- [ ] **Step 2:** `cargo test -p jian-runtime --test run machine` → the connected test FAILS.
- [ ] **Step 3:** Implement: decide the run's place kind before the quota check (the run already knows its place from the thread/agent machine choice); skip the check and the `woke_at` accounting when the kind is `Connected`. Read `jian-exec` first; prefer passing the `PlaceKind` the run already resolved over a new trait method.
- [ ] **Step 4:** Tests PASS; `cargo test -p jian-server --test wake` still passes; `make rust-check` passes.
- [ ] **Step 5:** Update the built-in skill that describes machine minutes if one mentions them (`grep -rn "machine minutes" skills/builtin crates/*/src`), per the Jian rule that behavior changes update the skill. Commit `fix(runtime): machine minutes count the gateway's machines, never one connected by Jian Remote`.

---

# Part B — jian-cloud

### Task B1: dev services and the `jian_store::Database` service

**Files:**
- Modify: `compose.yaml`, `Cargo.toml`, `src/app.rs`, `src/testing.rs`, `src/config/mod.rs`, `.env.example`
- Create: `docker/postgres-init.sql`, `src/config/jian.rs`, `src/services/mod.rs`, `src/services/jian.rs`
- Test: `tests/jian_service.rs`

**Interfaces:**
- Produces:
  - Config section `JianConfig { database_url: String /* JIAN_DATABASE_URL, required */, master_keys: Option<String> /* JIAN_MASTER_KEYS */, active_key_id: Option<String> /* JIAN_ACTIVE_KEY_ID */, master_key: Option<String> /* JIAN_MASTER_KEY */, migrate_platform: bool /* JIAN_MIGRATE_PLATFORM, default false */, gateway_url: String /* JIAN_GATEWAY_URL, required */ }`.
  - Container singleton `jian_store::Database`, opened with `DatabaseSource::External(DatabaseUrl::new(..))` and `.with_master_keys(Arc::new(LocalKeyring::from_json(..) | from_single(..)))`. On build: `migrate()` when `migrate_platform`, else `check_platform()`; failure fails the service.
  - Handlers use `Inject<jian_store::Database>`; non-handler code uses `laravel::resolve::<jian_store::Database>()`.

- [ ] **Step 1:** `compose.yaml`: `postgres:18-alpine`, volume mounted at `/var/lib/postgresql` (Postgres 18 image layout), `./docker/postgres-init.sql:/docker-entrypoint-initdb.d/init.sql:ro`. `init.sql` creates database `jian_platform_test`. Recreate: `docker compose down -v && docker compose up -d --wait` (dev data is only migrations).
- [ ] **Step 2:** `Cargo.toml`: `jian-store = { path = "../Jian/jian/crates/jian-store", default-features = false }`, `jian-core` likewise if its types are needed directly. (Switch to a git `rev` is a release step, Task B12.)
- [ ] **Step 3:** `.env.example`/`.env`: `JIAN_DATABASE_URL=postgres://postgres@127.0.0.1/laravel`, `JIAN_GATEWAY_URL=http://127.0.0.1:4410`, `JIAN_MIGRATE_PLATFORM=true` (dev only; comment says production's gateway owns migrations), `JIAN_MASTER_KEY=` (dev value generated with `openssl rand -base64 32`). `src/testing.rs` `with_envs`: `JIAN_DATABASE_URL=postgres://postgres@127.0.0.1/jian_platform_test`, `JIAN_MIGRATE_PLATFORM=true`, `JIAN_MASTER_KEY=<fixed synthetic base64 of 32 zero-ish bytes>`.
- [ ] **Step 4: Write the failing test** `tests/jian_service.rs`:

```rust
#[laravel::test]
async fn the_platform_database_is_available(app: Application) -> laravel::Result<()> {
    let db = app.resolve::<jian_store::Database>().await?;
    db.check_platform().await.expect("platform migrated");
    Ok(())
}
```

- [ ] **Step 5:** Implement config + singleton; `cargo test the_platform_database_is_available` → PASS.
- [ ] **Step 6:** Note for every later test: rows written through `jian_store::Database` are **committed** in `jian_platform_test` (they are outside Laravel's rolled-back transaction), so tests use unique random emails (`fake.unique().email()`) and never count platform rows globally.
- [ ] **Step 7:** Commit `Open the gateway's database through jian-store`.

### Task B2: users handle, workspaces and plans

**Files:**
- Rewrite: `database/migrations/0001_01_01_000000_create_users_table.rs` (never deployed; reset dev DB with `laravel migrate:fresh`)
- Create: `database/migrations/0001_01_01_000003_create_workspaces_table.rs`, `src/models/workspace.rs`, `src/support/mod.rs`, `src/support/plans.rs`, `src/config/plans.rs`
- Modify: `src/models/user.rs`, `src/models/mod.rs`
- Test: `tests/plans.rs`

**Interfaces:**
- Produces:
  - `users`: `id`, `account_id string unique`, `password nullable`, `remember_token`, timestamps (+ `sessions` table unchanged). `User { id: i64, #[auth(username)] account_id: String, password: Option<PasswordHash>, remember_token: Option<RememberToken>, created_at, updated_at }`. `User::account_id(&self) -> jian_store::AccountId` helper. Factory creates only the handle row; tests that need a real account use `actions::accounts::sign_in` (Task B3).
  - `workspaces`: `tenant_id string primary`, `name string`, `slug string unique`, `created_by string`, timestamps. `Workspace` with `route_key = "slug"`. `Workspace::tenant(&self) -> jian_store::TenantId`.
  - `enum Plan { Free, Pro }` (serde lowercase), `Plan::quotas(&self, limits: &PlanLimits) -> jian_store::Quotas`.
  - Config `PlanLimits { pro_machine_minutes: u64 /* PRO_MACHINE_MINUTES, required */, pro_max_concurrent_runs: Option<u32> /* PRO_MAX_CONCURRENT_RUNS */, pro_disk_bytes: Option<u64> /* PRO_DISK_BYTES */, free_max_concurrent_runs: Option<u32> /* FREE_MAX_CONCURRENT_RUNS */, free_disk_bytes: Option<u64> /* FREE_DISK_BYTES */ }`.
  - `enum SubscriptionStatus { Active, Trialing, PastDue, Canceled, Unpaid, Incomplete, IncompleteExpired, Paused }` and `Plan::effective(plan: Plan, status: SubscriptionStatus) -> Plan`: `Active | Trialing | PastDue` → `plan`; anything else → `Free`.

- [ ] **Step 1: Failing tests** `tests/plans.rs`: `free_has_no_machine_minutes_and_no_token_limit` (`Plan::Free.quotas(&limits).machine_minutes == Some(0)`, `monthly_tokens == None`), `pro_uses_configured_limits` (`machine_minutes == Some(limits.pro_machine_minutes)`, `monthly_tokens == None`), `past_due_keeps_the_plan_and_canceled_falls_to_free`.
- [ ] **Step 2:** `cargo test plans` → FAIL. **Step 3:** implement. **Step 4:** PASS, `laravel migrate:fresh` succeeds.
- [ ] **Step 5:** Commit `Add the users handle, workspaces and plans`.

### Task B3: `sign_in` — the one way an account enters the panel

**Files:**
- Create: `src/actions/mod.rs`, `src/actions/accounts.rs`, `src/actions/workspaces.rs`
- Test: `tests/sign_in.rs`

**Interfaces:**
- Consumes: Task A2 (`account_tenants`), `Database::{account_by_github, account_by_email, account, link_github, create_tenant, set_quotas, add_first_admin}`, `Plan`, `PlanLimits`, `Workspace`, `User`.
- Produces:
  - `enum Identity { Github { id: String, login: String, email: Option<String> /* only if verified */, name: Option<String> }, Email { email: String, name: Option<String> } }`
  - `enum SignInError { Disabled, UnverifiedGithubEmail }` (impl `Display`, mapped to a session status message by handlers).
  - `actions::accounts::sign_in(identity: Identity) -> laravel::Result<Result<User, SignInError>>`:
    1. GitHub: `account_by_github(id)`; else by verified email; else new. Email: `account_by_email`.
    2. Existing account disabled → `Err(Disabled)`.
    3. New account or account with no active membership → `actions::workspaces::create(owner_email, owner_name, "<Name>'s workspace")`.
    4. GitHub identity not linked yet → `link_github(account, id, login)`.
    5. Find or create `User` by `account_id`.
  - `actions::workspaces::create(email: &str, name: Option<&str>, workspace_name: &str) -> laravel::Result<(Workspace, AccountId)>`: random tenant id → `create_tenant` → `set_quotas(Free)` → `Workspace` row (slug = slugified name + `-` + 6 random chars) → `add_first_admin(NewMember { email, name, role: Admin, invited_by: None, password_hash: None, must_change: false })`. Each step tolerates having already happened.
  - `actions::workspaces::ensure_quotas(tenant: &TenantId, plan: Plan) -> laravel::Result<bool>` (true when it wrote).

- [ ] **Step 1: Failing tests** `tests/sign_in.rs`:
  - `a_new_github_identity_gets_an_account_a_free_workspace_and_a_user` — account exists, `account_tenants == [(t, Admin)]`, `quotas(t).machine_minutes == Some(0)`, workspace row named "Ada's workspace", `github_link(account).id == id`.
  - `signing_in_twice_creates_nothing_new` — same `User.id`, still one tenant.
  - `an_email_identity_creates_an_account_without_a_password` — member `has_password == false`.
  - `a_github_identity_with_an_unverified_email_is_refused_when_the_email_has_an_account` — `Err(UnverifiedGithubEmail)`, nothing linked.
  - `a_disabled_account_is_refused`.
  - `an_account_left_without_a_workspace_gets_one_on_sign_in` — create account via a membership then `disable_member` it (with a second admin present), sign in → a new active tenant.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Sign in creates or finds the Jian account and its personal workspace`.

### Task B4: login pages, GitHub, e-mail links, logout, disabled accounts

**Files:**
- Create: `src/http/handlers/{login,github_logins,github_callbacks,login_links,sessions}.rs`, `src/mail/mod.rs`, `src/mail/login_link.rs`, `src/http/middleware/active_account.rs`, `resources/js/pages/Auth/Login.tsx`, `resources/js/pages/Auth/LinkSent.tsx`
- Modify: `src/routes/web.rs`, `src/app.rs` (session guard stays `model::Users<User>`; register `active_account` on authenticated web routes; rate limiter `login-links`: 5/minute per IP and per email), `src/config/services.rs` (GitHub OAuth per `social-login.md`), `.env.example` (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`)
- Test: `tests/login.rs`, `tests/login_links.rs`, `tests/github_callbacks.rs`

**Interfaces:**
- Consumes: `sign_in` (B3).
- Produces routes: `GET /login` (`login::show`, guests only, page `Auth/Login`), `GET /auth/github` (`github_logins::create`), `GET /auth/github/callback` (`github_callbacks::show`), `POST /login-links` (`login_links::store`, input `{ email, name? }`), `GET /login-links/verify` (`login_links::show`, `temporary_signed_route` valid 15 minutes, carries `email` and `name`), `POST /logout` (`sessions::destroy`). After login: `Redirect::intended(workspaces::index)`.
- `LoginLink` mailable: subject `Your Jian Cloud sign-in link`, the signed URL, and "expires in 15 minutes".

- [ ] **Step 1: Failing tests:**
  - `login.rs`: `guests_see_the_login_page` (`assert_inertia().component("Auth/Login")`), `signed_in_users_are_redirected_away_from_login`.
  - `login_links.rs`: `requesting_a_link_mails_a_signed_url` (`mail::fake`, `assert_queued_where::<LoginLink>(|m| m.has_to("ada@example.com"))`), `an_invalid_email_is_rejected` (session error on `email`), `a_valid_link_signs_in_and_creates_the_workspace` (follow the URL from the faked mail → redirect to `workspaces::index`, authenticated), `a_tampered_link_is_refused` (403/invalid signature page, not authenticated), `an_expired_link_is_refused` (`app.travel(16.minutes())`), `link_requests_are_rate_limited` (6th request → 429).
  - `github_callbacks.rs` (fake the provider per `social-login.md#testing`): `a_github_callback_signs_in`, `an_unverified_github_email_matching_an_account_is_refused_with_a_message` (redirect to login with status), `a_disabled_account_cannot_sign_in`.
  - `sessions.rs` in `login.rs`: `logging_out_ends_the_session`, `a_session_of_an_account_disabled_later_is_ended_on_the_next_request` (sign in, `disable_account`, next GET → redirect to login).
- [ ] **Step 2:** FAIL. **Step 3:** implement handlers, mailable, middleware, pages (Login page: "Continue with GitHub" button and an email form; LinkSent page: "Check your inbox"). **Step 4:** PASS; `npm run types:check` and `npm run check` pass.
- [ ] **Step 5:** Commit `Sign in with GitHub or an e-mailed link`.

### Task B5: workspaces, policy, shared props and layout

**Files:**
- Create: `src/http/handlers/workspaces.rs`, `resources/js/layouts/AppLayout.tsx`, `resources/js/pages/Workspaces/Show.tsx`, `resources/js/pages/Workspaces/Settings.tsx`, `resources/js/pages/Account/Show.tsx`, `src/http/handlers/account.rs`
- Modify: `src/models/workspace.rs` (policy), `src/http/middleware/handle_inertia_requests.rs`, `src/routes/web.rs`
- Test: `tests/workspaces.rs`, `tests/account.rs`

**Interfaces:**
- Produces:
  - `WorkspacePolicy` (`#[policy]`, in `workspace.rs`): `view` = account is an active member (`Database::member` not disabled), else **404**; `update` = active admin, else 403. Helper `Workspace::member_of(&self, user: &User) -> laravel::Result<Option<jian_store::Member>>` used by every later workspace-scoped handler.
  - Routes: `GET /workspaces` (`index`: redirect to the first of `account_tenants`), `POST /workspaces` (`store`: `{ name }`, 1..=60 chars, creates via `actions::workspaces::create`, redirect to `show`), `GET /w/{workspace}` (`show`, page `Workspaces/Show` with plan, `quota_usage`, quotas), `GET /w/{workspace}/settings` (`edit`), `PUT /w/{workspace}` (`update`: `{ name }`, admin). `GET /account` (`account::show`: name, email, GitHub login).
  - Shared props (authenticated): `account { name, email }`, `workspaces [{ slug, name }]` (from `account_tenants` joined to `Workspace`), `currentWorkspace` when the route has one.
  - `AppLayout`: top bar with workspace switcher (+ "New workspace"), nav: Overview, Members, Billing, Usage, Settings; account menu with Account and Log out.
- [ ] **Step 1: Failing tests** `tests/workspaces.rs`: `guests_are_redirected_to_login`, `index_redirects_to_the_personal_workspace`, `members_see_the_overview` (`component("Workspaces/Show").has("plan")`), `a_non_member_gets_404` (account B on A's slug), `a_disabled_member_gets_404`, `creating_a_workspace_makes_the_creator_admin_on_free`, `a_blank_name_is_rejected`, `only_admins_rename` (member → 403, admin → name updated), `shared_props_list_only_my_workspaces`. `tests/account.rs`: `account_page_shows_name_and_email`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; front checks pass.
- [ ] **Step 5:** Commit `Workspaces, their overview and the panel layout`.

### Task B6: members and invitations

**Files:**
- Create: `src/http/handlers/{members,invitations,invitation_resends,invitation_acceptances}.rs`, `src/mail/invitation.rs`, `resources/js/pages/Members/Index.tsx`, `resources/js/pages/Invitations/Show.tsx`
- Modify: `src/routes/web.rs`
- Test: `tests/members.rs`, `tests/invitations.rs`

**Interfaces:**
- Consumes: `Workspace::member_of`, Task A2 (`set_member_role`, `LastAdmin`), `Database::{list_members, disable_member, create_invite, list_invites, revoke_invite, rotate_invite, live_invite, accept_invite}`, `jian_store::TokenHash::of`.
- Produces routes (all workspace routes 404 for non-members; writes admin-only, 403 otherwise):
  - `GET /w/{workspace}/members` (`members::index`: members + pending invites; page `Members/Index`).
  - `PUT /w/{workspace}/members/{account_id}` (`members::update`: `{ role: admin|member }`); `DELETE /w/{workspace}/members/{account_id}` (`members::destroy` → `disable_member`). `LastAdmin` → validation error on `role` / redirect back with error "A workspace needs at least one admin."
  - `POST /w/{workspace}/invitations` (`invitations::store`: `{ email, role }`, TTL 7 days, mails `Invitation`); `DELETE /w/{workspace}/invitations/{id}` (`invitations::destroy`); `POST /w/{workspace}/invitations/{id}/resend` → `invitation_resends::store` (`rotate_invite` + mail).
  - `GET /invitations/{token}` (`invitations::show`, public: workspace name, invited email; page `Invitations/Show`; unknown/used/expired → page with "This invitation is no longer valid").
  - `POST /invitations/{token}/accept` (`invitation_acceptances::store`, authenticated): signed-in account email must equal the invite email (else redirect back with "Sign in as <email> to accept"); `accept_invite(&TokenHash::of(token), None)`; redirect to the workspace.
  - `Invitation` mailable: subject `<Inviter> invited you to <Workspace> on Jian Cloud`, link to `/invitations/{token}`.
- [ ] **Step 1: Failing tests** `tests/members.rs`: `members_list_people_and_pending_invites`, `non_members_get_404`, `members_cannot_change_roles` (403), `admins_promote_a_member`, `the_last_admin_cannot_be_demoted` (error, role unchanged), `admins_disable_a_member` (that member's next request to the workspace → 404), `an_admin_of_another_workspace_cannot_touch_my_members` (404, unchanged). `tests/invitations.rs`: `admins_invite_by_email` (mail queued to that address), `members_cannot_invite` (403), `inviting_an_existing_member_is_rejected`, `resending_mails_a_new_link_and_kills_the_old` (old token page says invalid), `revoked_invitations_cannot_be_accepted`, `the_invited_person_accepts_after_signing_in_with_that_email` (becomes `Member`, also has a personal workspace), `a_different_account_cannot_accept`, `an_expired_invitation_is_invalid` (expiry is checked by Postgres `now()`, so `app.travel` does not reach it: create the invite directly with `create_invite(.., Duration::ZERO)` and assert its page says invalid).
- [ ] **Step 2:** FAIL. **Step 3:** implement (Members page: table with role select and disable button for admins; invite form; pending list with resend/revoke). **Step 4:** PASS; front checks pass.
- [ ] **Step 5:** Commit `Members and invitations`.

### Task B7: Stripe client, billing tables, checkout and portal

**Files:**
- Create: `database/migrations/0001_01_01_000004_create_billing_tables.rs`, `src/models/subscription.rs`, `src/services/stripe.rs`, `src/config/stripe.rs`, `src/http/handlers/{billing,checkouts,billing_portals}.rs`, `resources/js/pages/Billing/Show.tsx`
- Modify: `src/models/mod.rs`, `src/services/mod.rs`, `src/app.rs`, `src/routes/web.rs`, `.env.example`
- Test: `tests/billing.rs`, `tests/checkouts.rs`

**Interfaces:**
- Produces:
  - Tables: `billing_customers (tenant_id string primary, stripe_customer_id string unique, timestamps)`; `subscriptions (tenant_id string primary, stripe_subscription_id string unique, plan string, interval string, status string, current_period_end timestamp, cancel_at_period_end bool, timestamps)`; `stripe_events (id string primary, type string, received_at timestamp, processed_at timestamp nullable, error text nullable)`. Models `BillingCustomer`, `Subscription`, `StripeEvent` in `subscription.rs`.
  - `StripeConfig { secret_key /* STRIPE_SECRET */, webhook_secret /* STRIPE_WEBHOOK_SECRET */, pro_monthly_price /* STRIPE_PRICE_PRO_MONTHLY */, pro_yearly_price /* STRIPE_PRICE_PRO_YEARLY */, automatic_tax: bool /* STRIPE_AUTOMATIC_TAX, default false */ }`.
  - `services::stripe::Stripe` (singleton), form-encoded calls with the framework HTTP client to `https://api.stripe.com/v1`:
    - `create_customer(&self, tenant: &TenantId, email: &str, name: &str) -> laravel::Result<String>` (metadata `tenant_id`)
    - `checkout_url(&self, customer: &str, price: &str, success_url: &str, cancel_url: &str) -> laravel::Result<String>` (mode `subscription`; `automatic_tax[enabled]` and `customer_update[address]=auto` only when `automatic_tax`)
    - `portal_url(&self, customer: &str, return_url: &str) -> laravel::Result<String>`
    - `latest_subscription(&self, customer: &str) -> laravel::Result<Option<StripeSubscription>>` (`GET /subscriptions?customer=..&status=all&limit=1`, newest)
    - `struct StripeSubscription { id: String, status: SubscriptionStatus, price_id: String, current_period_end: i64, cancel_at_period_end: bool }`
    - `verify_webhook(&self, payload: &[u8], signature_header: &str, now: i64) -> Result<serde_json::Value, WebhookError>` — Stripe scheme: header `t=..,v1=..`; HMAC-SHA256 of `"{t}.{payload}"` with the webhook secret; constant-time compare; reject when `|now - t| > 300`.
  - `Plan::from_price(price_id: &str, config: &StripeConfig) -> Option<(Plan, Interval)>`; `enum Interval { Monthly, Yearly }`.
  - Routes (admin-only, 404 for non-members): `GET /w/{workspace}/billing` (`billing::show`: plan, interval, status, period end, cancel flag), `POST /w/{workspace}/checkout` (`checkouts::store`: `{ interval: monthly|yearly }` → find/create customer → external redirect to Checkout), `POST /w/{workspace}/billing-portal` (`billing_portals::store` → external redirect). Members (non-admin) see `billing::show` read-only.
- [ ] **Step 1: Failing tests** (`client::fake()` with Stripe responses): `tests/checkouts.rs`: `an_admin_is_sent_to_stripe_checkout_for_the_yearly_price` (request body has `line_items[0][price]=<yearly>`; redirect to the faked URL; one `billing_customers` row), `the_customer_is_reused_on_a_second_checkout`, `members_cannot_start_checkout` (403), `non_members_get_404`, `automatic_tax_is_sent_only_when_enabled`. `tests/billing.rs`: `billing_shows_free_without_a_subscription`, `admins_open_the_portal`. Unit tests in `tests/stripe_signatures.rs`: `a_valid_signature_is_accepted`, `a_wrong_signature_is_rejected`, `an_old_timestamp_is_rejected`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Stripe checkout and billing portal`.

### Task B8: webhook → subscription → quotas

**Files:**
- Create: `src/http/handlers/stripe_webhooks.rs`, `src/jobs/mod.rs`, `src/jobs/sync_subscription.rs`
- Modify: `src/routes/api.rs` (or web without CSRF, per `csrf.md`), `src/lib.rs`
- Test: `tests/stripe_webhooks.rs`, `tests/sync_subscription.rs`

**Interfaces:**
- Consumes: `Stripe::{verify_webhook, latest_subscription}`, `Plan::{from_price, effective, quotas}`, `Database::{tenant, set_quotas}`.
- Produces:
  - `POST /stripe/webhook` (`stripe_webhooks::store`): invalid signature → 400; inserts `StripeEvent` (`id` = event id); an id already stored → 200 and nothing else; for `customer.subscription.*` and `invoice.paid` / `invoice.payment_failed` dispatches `SyncSubscription { stripe_customer_id }` → 200. Other types → stored, 200.
  - `SyncSubscription { stripe_customer_id: String }` job: looks up `BillingCustomer` → `latest_subscription` → upsert `Subscription` (or delete row when none) → `set_quotas(tenant, Plan::effective(..).quotas(..))` → marks matching `StripeEvent`s processed. Unknown customer → succeeds doing nothing (logged).
- [ ] **Step 1: Failing tests:** `tests/stripe_webhooks.rs`: `a_bad_signature_is_rejected`, `an_event_is_stored_and_a_sync_is_queued` (`queue::fake`, `assert_pushed_where::<SyncSubscription>`), `the_same_event_twice_queues_one_sync`. `tests/sync_subscription.rs` (`client::fake`): `an_active_pro_subscription_sets_pro_quotas` (`quotas(t).machine_minutes == Some(pro_machine_minutes)`), `past_due_keeps_pro`, `canceled_returns_to_free` (`Some(0)`), `the_final_state_follows_stripe_not_event_order` (first fake returns canceled, job run; then fake returns active; job run → Pro), `a_subscription_cancelled_at_period_end_stays_pro_until_stripe_says_canceled`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Stripe webhooks keep quotas in step with subscriptions`.

### Task B9: daily reconciliation

**Files:**
- Create: `src/jobs/reconcile_workspaces.rs`
- Modify: `src/console/mod.rs` (schedule daily at 03:00 UTC), `src/jobs/mod.rs`
- Test: `tests/reconcile_workspaces.rs`

**Interfaces:**
- Consumes: `Database::{list_tenants, quotas, set_quotas}`, `Subscription`, `Workspace`, `Plan`.
- Produces: `ReconcileWorkspaces` job. For every tenant: no `Workspace` row → create one named "Workspace" (slug from tenant id) and `tracing::warn!`; expected quotas = effective plan of its `Subscription` (Free when none); stored quotas differ (including no row) → `set_quotas` and `tracing::warn!` with tenant id and both values. Returns nothing; idempotent.
- [ ] **Step 1: Failing tests:** `a_tenant_without_quotas_gets_free_quotas`, `a_tenant_without_a_workspace_row_gets_one`, `quotas_edited_by_hand_are_put_back`, `running_twice_changes_nothing_the_second_time`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Reconcile workspaces and quotas daily`.

### Task B10: usage page

**Files:**
- Create: `src/http/handlers/usage.rs`, `resources/js/pages/Usage/Show.tsx`
- Modify: `src/routes/web.rs`
- Test: `tests/usage.rs`

**Interfaces:**
- Consumes: `Database::{quota_usage, quotas, usage_by_day}`, `Workspace::member_of`.
- Produces: `GET /w/{workspace}/usage` (`usage::show`, any active member; page `Usage/Show`, props `quotas`, `usage` (this month), `daily` = `usage_by_day(30)` as `[{ day, provider, model, calls, input, output, cacheRead, cacheWrite, costUsd, unpriced }]` with `costUsd = cost_microusd / 1_000_000` as a decimal string). Page: bars of machine minutes / concurrent runs / disk against limits ("Unlimited" for `None`, "Not included in Free" for machine minutes 0 on Free), and a daily table/chart of tokens and estimated cost with the note "Estimated at list prices. Your provider bills you directly."
- [ ] **Step 1: Failing tests:** `members_see_usage_against_their_limits` (`has("quotas")`, `where("quotas.machineMinutes", 0)` on Free), `recorded_model_calls_appear_by_day` (record one usage row via `Database::record_usage` in the tenant, then `has("daily", 1)`), `non_members_get_404`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; front checks pass.
- [ ] **Step 5:** Commit `Usage page`.

### Task B11: `/connect` — hand-off to the Jian app

**Files:**
- Create: `src/http/handlers/{connections,connect_tokens}.rs`, `resources/js/pages/Connect/Create.tsx`
- Modify: `src/routes/web.rs`, `src/routes/api.rs`
- Test: `tests/connections.rs`

**Interfaces:**
- Consumes: `Database::{tenant, start_session}`, `Workspace::member_of`, `JianConfig.gateway_url`.
- Produces (OAuth-style native-app flow with PKCE, RFC 8252/7636, so a gateway token never travels in a redirect URL):
  - `GET /connect?redirect_uri=..&state=..&code_challenge=..&code_challenge_method=S256` (`connections::create`, authenticated; guests go to login and come back via intended URL). `redirect_uri` must be `jian://connect` or `http://127.0.0.1:<port>/<path>` / `http://localhost:<port>/<path>`; anything else → 400 page, no redirect. Page `Connect/Create`: "Connect the Jian app to …" with the account's workspaces.
  - `POST /connect` (`connections::store`: `{ workspace, redirect_uri, state, code_challenge }`): active member check (404 otherwise); stores `{ account_id, tenant_id, code_challenge, redirect_uri }` in the cache under a random 32-byte code for 2 minutes; external redirect to `redirect_uri?code=..&state=..`.
  - `POST /api/connect/token` (`connect_tokens::store`, JSON `{ code, code_verifier, redirect_uri }`): pulls the code (one use), checks `BASE64URL(SHA256(code_verifier)) == code_challenge` and the same `redirect_uri`, re-checks membership, `start_session(ctx, account, 30 days)` → `200 { token, expiresAt, gatewayUrl, workspace: { slug, name } }`. Any failure → `400 { error: "invalid_grant" }`.
- [ ] **Step 1: Failing tests:** `guests_are_sent_to_login_and_back`, `an_unknown_redirect_uri_is_refused`, `connecting_redirects_with_a_code_and_the_state`, `the_code_exchanges_for_a_gateway_session` (token starts with `js_`; `Database::member` for that tenant exists; response `gatewayUrl` = config), `a_code_works_once`, `a_wrong_verifier_is_refused`, `a_code_expires_after_two_minutes` (`app.travel(3.minutes())`), `connecting_to_a_workspace_i_am_not_in_gives_404`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Connect the Jian app to a Cloud workspace`.

### Task B12: release wiring and spec sync

**Files:**
- Modify: `Cargo.toml`, `README.md` (short "Running locally" section only), `docs/superpowers/specs/2026-12-01-jian-cloud-control-plane-design.md`

- [ ] **Step 1:** Spec sync: §6 says jian-cloud's tables live in the default `public` schema of the shared database, not a `cloud` schema (decided in planning: the store revokes PUBLIC's rights on `public`, so tenant roles cannot read them, and Laravel's test databases are built from migrations without a pre-created schema); §7.1/§9 say `/connect` uses a PKCE code exchange and `jian_store::Database::start_session` (no `jian-auth` dependency was needed).
- [ ] **Step 2:** README "Running locally": `docker compose up -d`, run the gateway with `DATABASE_URL` pointing at the compose Postgres (`cargo run -p jian-server-bin --no-default-features --features cloud` in `../Jian/jian`), `laravel migrate`, `laravel dev`.
- [ ] **Step 3:** Leave `jian-store` as a path dependency until Part A is merged and pushed; then switch to `{ git = "https://github.com/lucasaarch/jian", rev = "<merged sha>", default-features = false }` and record that the production gateway must run the same `rev`.
- [ ] **Step 4:** `cargo test`, `cargo clippy --all-targets`, `cargo fmt --check`, `npm run types:check`, `npm run check` → all pass.
- [ ] **Step 5:** Commit `Document local setup and sync the design with planning decisions`.

---

## Addendum (2026-12-02): Jian becomes single-user

**Decision (the owner, 2026-12-02):** multi-user is deleted everywhere: in the Jian gateway, in its crates and in the Cloud. Every home (a self-hosted gateway, or one Cloud tenant) has exactly one person: its owner. The Cloud has no workspaces, members or invitations. One home per account, and plan, billing and usage belong to the account. The desktop app stops running a local gateway and requires the Cloud (Free works). Self-hosted stays as an advanced path. No Jian release ever shipped the Rust gateway: tag v1.9.3 has no `crates/jian-store/migrations`, and `core-rust` is not in `main`. So there is no running old binary to protect.

This addendum supersedes Tasks A2 and A5 (`set_member_role`, `LastAdmin`, invite re-enabling) and B5–B6 (workspaces, members, invitations). It also replaces B11's workspace picker. Execution order: **C1 → C2 → R1 → C3 → V1 → B12**, then Part D (the desktop app as a Cloud client) as its own plan. jian-cloud stops compiling at C2, because it calls the removed member APIs, and compiles again at R1.

### Addendum Global Constraints
- **Part C (Jian worktree):** `part-a-constraints.md` binds, including: worktree only, TMPDIR on the SSD, nextest, and no AI attribution.
- **Part R1 and V1 (jian-cloud):** `part-b-constraints.md` binds.
- **Migrations stay forward-only.** Never edit an existing migration file. Add new ones: platform `0013+` and tenant `0046+`, numbered after the highest existing file.
  - Because no release shipped these tables, the removal migration ships in this same branch (C3), without waiting a release. Ruling R19.
- **Not multi-user, and must stay untouched:**
  - `people` (channel contacts) and `AgentRole` / `agents.role`
  - Telegram group `Member` and plan-syntax `Kind::Member`
  - `messages.seq`, `threads.next_seq`, the delta `seq`/`epoch`, and page cursors
  - token kinds `owner`, `machine`, `device` and `session`; `accounts` and `credentials`
  - systemd `multi-user.target`
  - per-tenant quotas and machine minutes
  - public artifact links (`link_hash`, `link_envelope`, `password_hash`, `platform/0012`): sharing with the outside world stays.
- **`thread_participants` stays for agents.** Only member participants go, so a DM is owner + agent.
- **`LOCAL_OWNER` stays.** It is the self-hosted owner's identity.
- **No dead code:** when a concept goes, its types, errors, routes, protocol messages, generated TS, cargo features, CLI commands, testkit helpers, CI lines and docs go with it, in the task that removes the concept.
- **Every task ends green** for the crates and apps it touches. The single exception is jian-cloud between C2 and R1.

### Task C1: one home, one view — remove visibility, grants, member participants and the audience

**Scope:** jian-store, jian-runtime, jian-core, jian-server, jian-protocol and the generated TS, plus the apps/jian request fields.

**Remove:**
- `Visibility` (jian-core `message.rs`), `agents.visibility`, `agent_viewers`, `projects.visibility`, `project_viewers`, `member_grants` and everything in `grants.rs`.
- `Viewer`-based filters: `agent_visible_sql`, `agent_managed_sql`, `can_see_agent`, `can_manage_agent`, `project_visible_sql`, `can_manage_project`, `can_manage_skill`, `can_manage_connector`, `require_members`. They become plain tenant-scoped reads. `Viewer` itself goes; if a caller still needs the acting account (for example `created_by`), pass the account id.
- Member rows in `thread_participants` and the member half of `add_participant` / `remove_participant`, with their routes `/v1/threads/{id}/participants…`.
- `audience.rs` (`AudienceCache`, `Changing`, `text_audience`, `commit_audience`), `thread_audience` and `artifact_audience.rs`.
- The per-account event feeds (`Scope::Some(account)` "one member's own feed"). Events fan out to the tenant's single feed.
- Artifact visibility owner/members/workspace and `artifact_members`. An artifact is the owner's, plus an optional public link.
  - Runtime tools `share_artifact` and `set_artifact_visibility`: drop them, or reduce them to the public-link operations.
  - Route `/v1/artifacts/{id}/visibility`: drop it. Keep `/share`, `/link` and `/password` only for public links.
- `/v1/grants`, `agents::{grants,give,revoke}`.
- Protocol types: `GrantRequest`, `GrantsPage`, `GrantSummary`, `ParticipantView`, `ParticipantChange`, `AddParticipantRequest`, and any visibility fields. Regenerate `packages/protocol/src/generated/`.
- The apps/jian `visibility` request fields (`platform/gatewayApi.ts`, `creation/useAgentCreation.tsx`) and the stories that use them.

**Do not drop tables or columns here.** Stop reading and writing them; C3 drops them.

**Tests:**
- Delete tests that exist only for these concepts (`tests/audience.rs`, `tests/artifact_sharing.rs`, the grant and visibility cases).
- Refactor the rest (threads, projects, artifacts, memories, connectors, skills, gateway `threads.rs`) to the single-view semantics.
- Keep `jian_testkit::TwoTenants` isolation coverage. Tenant isolation is untouched and must stay proven.
- New test, `everything_in_a_home_is_visible_to_its_owner_session_and_owner_token`: an agent, a project and a thread created by one principal are listed by the other. Use the gateway integration style.

**Checks:** nextest for every touched crate, clippy `-D warnings` for those crates, `cargo fmt --all`, and the protocol TS regeneration plus its check. In apps/jian, run the typecheck and lint scripts from its package.json.

**Commit:** `refactor: one home, one view — drop visibility, grants and the audience`

### Identity lives in the control plane (decision 2026-12-02, supersedes the first C2/R1/C3)

The gateway stops knowing people. It knows **homes** (tenants) and the **tokens of a home**:
- the owner token (self-hosted root);
- session tokens (`js_`);
- machine tokens (`jrm_`);
- device tokens.

People live where they sign in:
- **In the Cloud**, the identity is jian-cloud's `users` row: e-mail, name, GitHub id, avatar, disabled state, and the home it owns. The control plane issues a home's session tokens through `/connect`.
- **In self-hosted**, there is one owner per install. They sign in with the owner token, `JIAN_API_TOKEN` (at least 32 characters, as in Jian v1). There is no password and no username.

Nothing is replicated between the two. As a result, these all go:
- `platform.accounts`, `credentials`, `members`, `invites` and the GitHub login links;
- `api_tokens.account_id`;
- every `created_by` / `author_account` / `invited_by` reference to an account;
- the gateway's sign-in flows (`email-login`, `github-login`, password) and the whole `jian-auth` crate.

The desktop app keeps a discreet "Use your own server" link on its login screen for self-hosted. That is Part D, planned separately.

### Task C2: the gateway knows homes, not people

**Scope:** jian-store, jian-auth, jian-server, jian-protocol plus the generated TS, jian-runtime, jian-import, jian-testkit, `bins/jian-server` (CLI and features), apps/jian, the web panel if it signs in, and CI.

**Add:**
- jian-store `start_session(&TenantCtx, ttl) -> NewSession`. A session belongs to a home, not to an account. `revoke_sessions(&TenantId) -> Result<u64>` lets the control plane cut every session of a home, for example when it disables a user.
- **Self-hosted sign-in is the owner token.** `JIAN_API_TOKEN`, or the generated owner token when it is unset, works the way it already does (`bins/jian-server/src/owner_token.rs`, `tokens/owner.rs`). There is nothing to add: the web panel and the desktop app's "Use your own server" take the gateway URL and that token. Remove every password sign-in.

**Remove:**
- jian-store `accounts.rs`, `members.rs` + `members/roles.rs` and `invites.rs`, plus the account parts of `sessions.rs` (`login_candidate`, etc.).
- The GitHub login-link store code (`platform/0010`), unless it serves something other than sign-in. Check, and say which in the report.
- Errors: `LastAdmin`, `TenantHasMembers`, `AccountInOtherTenants`, `InvalidInvite`, and every account error.
- **The whole `jian-auth` crate.** Every flow in it is about accounts or credentials, including password hashing and `must_change`. Remove it from the workspace and from every dependent `Cargo.toml`.
- `Principal.role`, `is_admin()`, `require_admin`, `owner_only`, `workspace_account_id()`. Every principal of the home is the owner.
- Routes `/v1/members…`, `/v1/invites…`, `/v1/auth/invite/accept`, `/v1/auth/login`, `/v1/auth/password`, and the GitHub/e-mail sign-in routes. Also the `invite.send` job and its testkit coverage entry, plus `mail_settings` if only invitations or link login used it.
- Protocol: the member, role, invite, reset-password and account types, plus `Me.role` and `Me`'s account fields. `Me` describes the home. Regenerate the TS.
- Cargo features `multi-user`, `email-invitations`, `email-login` and `github-login`, in jian-server, bins/jian-server and `.github/workflows/rust.yml`.
- `bins/jian-server` `users_cli.rs` and its `jian users …` commands. The owner token stays configured as it is today.
- apps/jian `useIsAdmin` and its call sites, plus any account fields it reads from `Me`.

**Refactor:**
- `messages.author_kind 'member'` becomes "the owner wrote it", with no account. Keep the stored value or migrate it in C3; drop `author_account` usage.
- `threads.created_by`, `schedules.created_by` and memory origin `member:<id>` stop being written. Use the owner, or nothing.
- jian-import `owner.rs`: it no longer creates a first admin. Owner-authored content is just the owner's, and `--import-owner-email` goes if nothing needs it any more.

**Tests:**
- Delete the account, member, invite, role and Cloud sign-in suites.
- Add:
  - `a_session_opens_one_home_and_revoking_the_homes_sessions_cuts_it`
  - `changing_jian_api_token_cuts_the_old_owner_token` (keep or extend the existing owner-token test)
  - `there_is_no_password_sign_in` (the login routes answer 404)
- Keep `TwoTenants` isolation.

**Checks:** as in C1, plus `make rust-check` if it can finish on this Mac; say what did not run.

**Commit:** `refactor!: the gateway knows homes, not people`

### Task T1: pin Rust 1.99.1 in the Jian repo

The owner chose 1.99 for both repos. Laravel for Rust 0.1.4 needs at least 1.99, and jian-cloud compiles the Jian crates.

- Add `rust-toolchain.toml` with `channel = "1.99.1"`, `components = ["clippy", "rustfmt"]` and `profile = "minimal"`.
- In `.github/workflows/rust.yml`, change `toolchain: 1.98.0` to `1.99.1`.
- In `.github/workflows/ci.yml`, change every `dtolnay/rust-toolchain@stable` job to `dtolnay/rust-toolchain@master` with `toolchain: 1.99.1`.
- Any doc that names 1.98 now says 1.99.1.
- Run `cargo clippy --workspace --all-targets --locked -- -D warnings` under 1.99.1 for the default build, `--features local`, and `--no-default-features --features cloud`, and make it clean.
  - Fix every lint that 1.99 adds over 1.98. Do not add blanket `allow`s. An allow needs a reason, stated where it is written.
  - Ruling R24 retires once this is clean.
- Also run `cargo fmt --all --check` and `cargo check --workspace --all-targets --locked`.
- Commit: `build: pin Rust 1.99.1`.

### Task P1: the phone is a client

The owner decided that a paired phone (`jd_`) is a client of the tenant, just like the desktop app.

**Change:**
- `Principal::is_owner` becomes "owner token, session or phone". The phone gets every client-WebSocket topic and passes `require_owner`.
- **Exception:** managing tokens and devices stays with the owner token and sessions only. That covers issuing, rotating and revoking machines and phones over HTTP or `client_ws/requests.rs`, and the owner-token rotation. Name the narrower predicate, for example `is_owner_or_session`, and use it only there.
- `Topic::Skills`, `Topic::Machines` and `ListMachines` over the socket are not owner-gated today. Gate them on the same predicate as their HTTP routes. A machine token gets none of them.

**Tests:**
- `a_phone_follows_threads_projects_and_artifacts`
- `a_phone_cannot_pair_or_revoke_devices_or_machines`
- `a_machine_token_is_refused_on_owner_routes`. Add `jrm_` to the existing owner-route loop.

**Doc fixes:**
- In `revoke_sessions`, say that open sockets close at the next recheck, which is 30 s or less.
- Remove the stale `apps/jian/src/components/settings/McpFlow.tsx:18` comment about `canManage`.

**Commit:** `feat(server): a paired phone is a client of the tenant`

### Task R1 (jian-cloud): one home per account, identity here

**Data:** a new migration.
- `users` gains `tenant_id` (unique, nullable until the home exists), `github_id` (unique) and `disabled_at`, plus whatever the handle to jian-store held.
- `users.account_id` goes, together with the `User::account()` link and every jian-store account call.
- It drops `workspaces`.
- `billing_customers` and `subscriptions` stay keyed by tenant.

**Sign-in (`actions::accounts::sign_in`):**
- Identity is jian-cloud only. It covers GitHub (verified e-mail; `github_id` match or link) and the e-mail link.
- Then `actions::tenants::ensure(&User) -> Result<TenantId>`:
  - If `users.tenant_id` is null, it does `create_tenant` with a random valid id, then writes `users.tenant_id`, then sets Free quotas.
  - It is idempotent and repairs a crash: a tenant that no user points at is an orphan for the reconcile.
- Disabled users can't sign in.
- Disabling a user calls `revoke_sessions(tenant)`. Add a console command `users:disable {email}` for operators, if the framework makes it simple.

**Routes:**
- They live inside `(Authenticate, active_account)`.
- `GET /` is the overview: plan, this month's usage summary, and how to connect the app.
- `GET /usage`, `GET /billing`, `POST /billing/checkout`, `POST /billing/portal`, `GET /account`.
- `GET|POST /connect` is consent without a picker. B11's security rules all stay.
- The token endpoint re-checks that the user is active and that `users.tenant_id` equals the stored tenant, then calls `start_session(tenant, 30 days)`.

**Remove:**
- The workspace handlers; members, invitations, resends and acceptances.
- The `Invitation` mailable; the `invitation` session key and its handling in `login::complete`; the `invitations` throttle.
- The shared props `workspaces` and `currentWorkspace`. Replace them with `plan` and `account {name, email, avatar}`.
- The `/w/{slug}` prefix, `WorkspacePolicy`, and the pages and tests of all of these.

**Reconcile:** rename it `ReconcileTenants`.
- The Stripe re-sync stays.
- The quotas of each user's home are restored to its plan.
- A tenant that no user points at is an orphan: give it Free quotas, warn and report it, and never delete it.

**Tests:**
- Rewrite sign-in, billing, webhook, reconcile, usage and connect.
- Delete workspaces, members and invitations.
- Add:
  - `signing_in_twice_keeps_one_tenant`
  - `a_user_without_a_tenant_gets_one_at_sign_in`
  - `connect_issues_a_session_for_my_tenant`
  - `a_disabled_user_cannot_exchange_a_code`
  - `disabling_a_user_revokes_their_tenants_sessions`

**Checks:** full `cargo test`, clippy `-D warnings`, `cargo fmt --check`, `npm run types:check`, `npm run check`.

**Commit:** `One home per account: identity in the control plane, no workspaces`

### Task C3: drop the multi-user and account tables, finish the docs

**Carried from C2 and the owner:**
- Platform migrations start at `0014`, because C2 added `0013_sessions_open_a_home.sql`.
- Revoke or delete old account-bound session rows before `api_tokens.account_id` goes.
- `threads.created_by` and `objectives.set_by` still mean "the owner". Replace their use before you drop them.
- Remove every `LOCAL_OWNER` bind together with the account-reference columns, then delete the `LOCAL_OWNER` constant (ruling R27).
- Narrow the `artifacts.visibility` CHECK to `owner|external`, and drop the `ArtifactVisibility::stored` fallback.
- Rewrite the `thread_participants` CHECK so it is agents only.
- Remove C1's four temporary `'workspace'` INSERT constants. Both implementer reports list them.

**Migrations:**
- Platform: drop `invites`, `members`, the GitHub login-link table(s) if C2 removed their code, `credentials`, `api_tokens.account_id`, and `accounts`, in dependency order.
- Tenant: drop `agent_viewers`, `member_grants`, `project_viewers`, `artifact_members`; the member-only `visibility` columns (keep what public links need); the member rows of `thread_participants`; and the `created_by`/`author_account` account references.
- Verify every name against the code.
- Prove with grep that no code references a dropped object.

**Docs:**
- `bins/jian-server/README.md`: people, routes, e-mail and invitations go; sign-in is the owner token `JIAN_API_TOKEN`.
- `crates/AGENTS.md`, `crates/CLAUDE.md`, and the `jian-store` lib docs.
- `jian-protocol/src/health.rs`.
- `skills/builtin/about-jian.md`: one owner per home, the Cloud is where you sign in, self-hosted is the advanced path.
- Leave `docs/releases/*` alone.

**Tests:** `migrations_drop_every_multi_user_and_account_object` (information_schema).

**Checks:**
- Full nextest or `make rust-check`, plus clippy and fmt.
- A leftover grep (`invite`, `members`, `account`, `LastAdmin`, `audience`, `visibility`, `is_admin`, `multi-user`, `MemberRole`, `github_login`, `link_login`). List every hit with the reason it stays; the untouched list in the addendum constraints applies.

**Commit:** `refactor(store)!: drop the multi-user and account tables`

### Task V1 (jian-cloud): the Jian look

**Sources:**
- `/Volumes/Data/Developer/Jian/jian/.worktrees/cloud-control-plane/apps/jian`: `src/styles.css` tokens, `src/assets/jian.svg`, and the components Button, Card, InputField, Dialog, Picker, Page, AppShell and CopyField.
- `/Volumes/Data/Developer/Jian/usejian.app` for brand use: logo lockup, wordmark, favicon and type.

**Do:**
- Port the dark tokens only (`canvas #000`, `surface #111`, ink, muted, line, hover, accent, good, bad, and glass), set as the root values. There is no light theme and no theme toggle; remove the scaffold's appearance and theme code.
- Fonts: Playfair Display for hero titles, via `@fontsource/playfair-display`, the same package apps/jian uses. Use the same sans stack as apps/jian.
- Bring over the logo and favicon.
- Port the core components into `resources/js/components/`. Port them by adapting, not by importing across repos. Keep their structure and class names close to the source so future syncs are easy.
- Restyle `AppLayout`: a sidebar or top bar with the logo and Overview, Usage, Billing and Account, with the account menu and sign-out. Then restyle every page: Auth (login, confirm link), Overview, Usage, Billing, Account and Connect.
- Remove the scaffold's leftover pages and components that nothing uses.
- Document `APP_URL=https://cloud.usejian.app` in `.env.example`.

**Tests:**
- Existing HTTP tests must still pass.
- Add one `the_layout_is_dark_only` test if the root view template can be asserted (the `<html>` element carries `class="dark"` or `color-scheme: dark`, with no theme script). Otherwise state in the report why it can't be.
- Front checks: `npm run types:check`, `npm run check` and `npm run build`.

**Evidence:** take screenshots of every page in a real browser against the dev server, and put the paths in the report. Use the `run` skill or a headless browser, and save them under `.superpowers/sdd/.../screens/`, which is git-ignored.

**Commit:** `Use Jian's visual identity`
