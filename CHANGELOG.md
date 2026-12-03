# Changelog

Every release of Jian, newest first.

Jian 2 is the Rust core in `crates/` and `bins/`, with its app in `apps/`. A version with `-rc.N`
is a release candidate. The notes of the 1.x Node gateway that Jian 2 replaces left with its code;
the git history keeps them.

<!-- Generated from docs/releases by scripts/changelog.mjs. Edit the release note, then run `make changelog`. -->

## 0.1.0-rc.1 — 2026-12-03

The first release candidate of Jian rewritten in Rust, with its own database inside.

### Jian 2

* **One program, its own database:** the gateway is a single binary with PostgreSQL 18 inside. Set `DATABASE_URL` to use a Postgres of your own instead.
* **Two editions:** the self-hosted gateway serves the web panel and can run MCP servers over stdio and a process on its own machine. The Cloud edition leaves those out and refuses private addresses.
* **Channels and plugins:** WhatsApp, Telegram, Discord, Slack and an API channel; GitHub, Linear and MCP servers.
* **Desktop app:** the new app signs in to the Jian Cloud, or to a server you run. It makes the computer a machine of that gateway, and has a browser of its own on macOS that an agent can use.
* **Jian Remote:** a worker for Linux machines. It lets an agent run commands, work with files and use the screen of that machine.
* **The OAuth relay:** `jian-relay` is published as its own image.

### Installing it

* **Gateway:** `docker run -v jian-data:/data -p 4410:4410 ghcr.io/lucasaarch/jian-server:0.1.0-rc.1`. The Cloud edition is `ghcr.io/lucasaarch/jian-server:0.1.0-cloud-rc.1` and the relay is `ghcr.io/lucasaarch/jian-relay:0.1.0-rc.1`. All three are built for amd64 and arm64.
* **Jian Remote on Linux:** `curl -fsSL https://raw.githubusercontent.com/lucasaarch/jian/core-rust/bins/jian-remote/install.sh | sh -s -- --pre`. Without `--pre` the script installs the latest final release, and there is none yet.
* **Desktop app:** release candidates come without installers. Build it from the source in `apps/jian`.

### Upgrading

* Jian 2 is a new program with a new database, so a 1.x gateway cannot be upgraded in place. `jian-server import --from old.sql --import-master-key <base64>` brings over the old secrets, machines and phones. Conversations, agents and memories are listed with their row counts, but not imported yet.
* A release candidate is reached only by its own tag. `latest` and `jian-remote update` stay on final releases; `jian-remote update --pre` follows candidates.
