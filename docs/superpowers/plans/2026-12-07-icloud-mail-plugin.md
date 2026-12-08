# Official iCloud Mail Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an official iCloud Mail connector using Apple's app-specific passwords for on-demand mailbox and message operations.

**Architecture:** Extend `jian-plugin-api` with a narrowly scoped iCloud Mail transport capability that opens only Apple's IMAP/SMTP endpoints through the host. Implement the protocol in a native `jian-plugin-icloud-mail` crate, with the app-specific password in the vault and explicit read/write tools. Register it in both Jian editions; the plugin serves its own skill alongside its tools.

**Tech Stack:** Rust 2024, `jian-plugin-api`, host-controlled TLS streams, IMAP, SMTP submission, MIME parsing.

**Spec:** `docs/superpowers/specs/2026-12-07-icloud-mail-plugin-design.md`

## Global Constraints

- The host, not plugin code, controls outbound connections; only Apple's documented IMAP/SMTP hosts and ports are available to this capability.
- TLS certificate validation is mandatory; send no credentials before TLS is established.
- Email address is non-secret config; app-specific password is only a vault `Secret`.
- Bound message counts, response sizes, attachment metadata and operation timeouts.
- Do not support POP, permanent deletion, polling, or attachment execution.
- Product-facing strings and plugin-owned skill content are English.
- Do not create or run tests unless the user asks for testing or verification.

## Review Focus

- App-specific password replacement/revocation never leaks the old or new secret.
- SMTP STARTTLS failures never fall back to plaintext authentication.
- IMAP input derived from the agent cannot inject raw commands or select another account.
- MIME nesting, oversized messages, malformed encodings, and attachments stay bounded.
- One provider outage or bad account does not remove tools from other accounts or stop a run.

### Task 1: Host-owned iCloud Mail transport

**Files:**
- Modify: `crates/plugins/jian-plugin-api/src/host.rs`
- Modify: `crates/plugins/jian-plugin-api/src/plugin.rs`
- Modify: `crates/plugins/jian-plugin-api/src/lib.rs`
- Modify: `crates/jian-server/src/connectors/plugin_host.rs` and relevant HTTP/TLS setup.

**Interfaces:**
- Produces a permission-gated host capability for only `imap.mail.me.com:993` and `smtp.mail.me.com:587`.
- The capability must provide TLS-validated IMAP TLS and SMTP STARTTLS streams without exposing arbitrary-host sockets to plugins.
- The plugin never receives a raw network client or store handle.

- [ ] Define the endpoint enum and stream abstraction in `jian-plugin-api`; declare the corresponding permission.
- [ ] Implement host dialing with DNS/address validation, TLS validation, STARTTLS enforcement for SMTP, connect/read/write timeouts and cancellation.
- [ ] Ensure host logs and errors omit credentials and message contents.
- [ ] Inspect Cloud and self-hosted host construction to ensure both editions enforce the same Apple-only boundary.
- [ ] Review the five Review Focus transport cases; do not add/run tests unless requested.

### Task 2: iCloud Mail plugin crate

**Files:**
- Create: `crates/plugins/jian-plugin-icloud-mail/Cargo.toml`
- Create: `crates/plugins/jian-plugin-icloud-mail/src/lib.rs`
- Create focused modules for account setup, IMAP operations, SMTP/MIME, input schemas, and errors.

**Interfaces:**
- Consumes: the typed iCloud Mail transport from Task 1, plus standard Jian plugin account and tool types.
- Produces: `plugins() -> Vec<Arc<dyn Plugin>>`, plugin ID `icloud-mail`.
- Connect fields: Apple Account email and app-specific password; password is saved as a vault secret.

- [ ] Implement connect validation with one authenticated IMAP operation and non-secret account details.
- [ ] Implement bounded mailbox listing, search, message fetch, send, reply, mark read/unread, and move operations.
- [ ] Encode IMAP commands from validated structured inputs; parse server replies and MIME without exposing credentials.
- [ ] Implement clear readiness failures for revoked credentials and timeouts; tool schemas distinguish read-only and write operations.
- [ ] Add a plugin-owned skill with safe usage guidance for untrusted email content and the exact supported operations.
- [ ] Review the five Review Focus cases; do not add/run tests unless requested.

### Task 3: Workspace and binary registration

**Files:**
- Modify: `Cargo.toml`
- Modify: `bins/jian-server/Cargo.toml`
- Modify: `bins/jian-server/src/plugins.rs`
- Modify: `crates/jian-skills/src/catalog.rs`

**Interfaces:**
- Consumes: `jian_plugin_icloud_mail::plugins()`.
- Produces: iCloud Mail present in `builtin_plugins()` in both editions.
- Produces: Built-in iCloud Mail skill registered and gated by its tools.

- [ ] Add workspace and binary dependencies and register the plugin.
- [ ] Serve the iCloud Mail skill from the plugin and require its available tool prefix in a run.
- [ ] Inspect feature resolution to ensure cloud and self-hosted variants use the host transport and no edition-specific bypass.

