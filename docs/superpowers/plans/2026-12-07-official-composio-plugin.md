# Official Composio Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an official Jian connector that discovers and invokes apps through Composio's hosted Tool Router session.

**Architecture:** Add `jian-plugin-composio` following the `jian-plugin-mcp` HTTP JSON-RPC and `jian-plugin-linear` account patterns. The plugin stores the owner's Composio project key in the account vault, creates a stable owner-scoped session via Composio's current session API, and adapts that session's MCP catalog and calls to Jian tools. Register it in the server binary for self-hosted and Cloud editions; the plugin serves its own skill alongside its tools.

**Tech Stack:** Rust 2024, `jian-plugin-api`, host HTTP(S), Composio Session REST API and hosted MCP.

**Spec:** `docs/superpowers/specs/2026-12-07-official-composio-plugin-design.md`

## Global Constraints

- Credentials live only in the Jian vault and redacted `Secret` values.
- HTTPS requests go through `AccountContext` host HTTP; no SDK-owned client or subprocess.
- Session and catalog state is keyed by Jian account ID and tool availability is per run.
- Bound response and catalog sizes; malformed or excessive tool definitions are omitted safely.
- Product-facing strings and plugin-owned skill content are English.
- Do not create or run tests unless the user asks for testing or verification.

## Review Focus

- Session creation receives the same stable Jian installation identity after reconnect; account replacement does not mix users.
- Catalog refresh races for one account share state; concurrent accounts stay isolated.
- Tool schemas that are malformed, oversized, or unsupported are not exposed to the model.
- Composio errors and transport diagnostics never contain API keys, session headers, or auth-bearing URLs.
- Expired/unavailable Composio sessions withhold only this account's tools and do not block a run.

### Task 1: Composio plugin crate

**Files:**
- Create: `crates/plugins/jian-plugin-composio/Cargo.toml`
- Create: `crates/plugins/jian-plugin-composio/src/lib.rs`
- Create focused modules for API/session lifecycle, MCP RPC, catalog, account connection, and errors.

**Interfaces:**
- Consumes: `Plugin`, `ConnectField`, `ConnectContext`, `AccountContext`, `ToolDef`, `Secret`, and host `HttpRequest`/`HttpResponse` from `jian-plugin-api`.
- Produces: `plugins() -> Vec<Arc<dyn Plugin>>` and plugin ID `composio`.
- Account config stores only the opaque generated `user_id`; API key goes in the vault. The Composio session lives in account-scoped runtime memory and is recreated after restart.

- [ ] Read the spec and inspect existing MCP HTTP JSON-RPC and account connection implementations.
- [ ] Implement the UI's field-based `connect_start`/`connect_finish` flow: validate a hosted session at start, hold the API key only in `PendingConnect.verifier: Secret`, then create the account at finish. Do not rely on `new_account` alone or create an orphanable account at start.
- [ ] Implement the session create/reuse flow with an opaque random user identity generated once when the account is created and persisted in config, without sending tenant or agent identity.
- [ ] Implement the current hosted MCP session flow, paged/bounded `tools/list`, supported JSON Schema adaptation, and bounded `tools/call` through the host HTTP client; accept only Composio HTTPS origins and revalidate redirects before forwarding credentials.
- [ ] Implement per-account synchronized catalog/session lifecycle, redacted errors, retry/readiness, and expiry handling.
- [ ] Add the built-in `Composio` skill describing actual discovery, connection, and tool use.
- [ ] Review all request, response, log, and error paths against the five Review Focus cases; do not add/run tests unless requested.

### Task 2: Workspace and binary registration

**Files:**
- Modify: `Cargo.toml`
- Modify: `bins/jian-server/Cargo.toml`
- Modify: `bins/jian-server/src/plugins.rs`
- Modify: `crates/jian-skills/src/catalog.rs`

**Interfaces:**
- Consumes: `jian_plugin_composio::plugins()`.
- Produces: Composio present in `builtin_plugins()` for both binary editions.
- Produces: Built-in Composio skill registered in the Jian skill catalog.

- [ ] Add the workspace path dependency and binary dependency using existing workspace conventions.
- [ ] Register the plugin beside MCP/GitHub/Linear.
- [ ] Serve the Composio skill from the plugin and offer it only when its tools are available.
- [ ] Inspect feature resolution to ensure the plugin compiles in both `self-hosted` and `cloud` without enabling stdio.

