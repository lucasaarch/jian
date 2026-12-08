# Official iCloud Calendar Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an official iCloud Calendar connector using Apple's app-specific passwords and CalDAV discovery.

**Architecture:** Implement a native `jian-plugin-icloud-calendar` crate using only the Jian host's HTTP capability. Discover the CalDAV principal and calendar home with WebDAV, validate Apple HTTPS hosts on every discovered URL, and use CalDAV reports for bounded event reads. Create and update iCalendar resources with ETag concurrency checks. Register in both editions; the plugin serves its own skill alongside its tools.

**Tech Stack:** Rust 2024, `jian-plugin-api`, host HTTP(S), WebDAV XML, CalDAV, iCalendar.

**Spec:** `docs/superpowers/specs/2026-12-07-icloud-calendar-plugin-design.md`

## Global Constraints

- Store the Apple Account email and validated discovery URLs in config; the app-specific password is only a vault secret.
- Use HTTPS and the host HTTP client; never forward Basic credentials to a non-Apple origin.
- Preserve only discovery URLs that pass HTTPS and Apple iCloud CalDAV host validation, including shard hosts.
- Bound query time ranges, result counts, XML/body sizes and timeouts.
- Use ETag/If-Match on event updates; do not permanently delete events.
- Product-facing strings and plugin-owned skill content are English.
- Do not create or run tests unless the user asks for testing or verification.

## Review Focus

- Redirects or XML `href` values to non-Apple hosts never receive Basic credentials.
- `207 Multi-Status` property-level failures are distinguished from successful outer HTTP status.
- Event time zones, recurrence rules, and unknown properties are preserved or updates are refused.
- Stale ETags return a conflict rather than overwriting a newer event.
- Revoked passwords and unavailable iCloud do not prevent other agent tools from running.

### Task 1: iCloud Calendar plugin crate

**Files:**
- Create: `crates/plugins/jian-plugin-icloud-calendar/Cargo.toml`
- Create: `crates/plugins/jian-plugin-icloud-calendar/src/lib.rs`
- Create focused modules for connection/discovery, WebDAV XML, CalDAV queries, iCalendar models, tools, and errors.

**Interfaces:**
- Consumes: `AccountContext`/`ConnectContext`, `HttpRequest`/`HttpResponse`, `Secret`, `ToolDef`, and standard plugin types.
- Produces: `plugins() -> Vec<Arc<dyn Plugin>>`, plugin ID `icloud-calendar`.
- Connect fields: Apple Account email and app-specific password; password is saved in the vault.

- [ ] Implement credential validation and RFC 6764/RFC 4791 principal/calendar-home discovery.
- [ ] Validate every redirect and discovered URL before making authenticated requests; persist only validated discovery state.
- [ ] Implement calendar listing and bounded `calendar-query` reports returning event identity, title, time range, and description.
- [ ] Implement event create/update using iCalendar resources; updates carry `If-Match` ETags and refuse unsafe round-trips.
- [ ] Enforce request/response limits and redacted readiness diagnostics.
- [ ] Add a plugin-owned skill describing available tools and safe handling of untrusted event text.
- [ ] Review the five Review Focus cases; do not add/run tests unless requested.

### Task 2: Workspace and binary registration

**Files:**
- Modify: `Cargo.toml`
- Modify: `bins/jian-server/Cargo.toml`
- Modify: `bins/jian-server/src/plugins.rs`
- Modify: `crates/jian-skills/src/catalog.rs`

**Interfaces:**
- Consumes: `jian_plugin_icloud_calendar::plugins()`.
- Produces: iCloud Calendar present in `builtin_plugins()` in both editions.
- Produces: Built-in iCloud Calendar skill registered and gated by its tools.

- [ ] Add workspace and binary dependencies and register the plugin.
- [ ] Serve the iCloud Calendar skill from the plugin and require its available tool prefix in a run.
- [ ] Inspect feature resolution to ensure cloud and self-hosted builds use the same HTTP and credential boundaries.
