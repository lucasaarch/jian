![Jian — self-hosted agent gateway.](docs/readme-banner.png)

# Jian

Jian is a self-hosted gateway that gives AI agents a persistent identity. A profile keeps its own
instructions, model, memory and tools, and every session and channel that belongs to it works from
that same context, so a conversation started on WhatsApp continues in the panel without repeating
anything.

It runs on your own machine or server. Provider keys, OAuth tokens and channel credentials are
stored encrypted (AES-256-GCM) in its database, not in a vendor's account.

This is Jian 2: the gateway rewritten in Rust as one binary with its own PostgreSQL inside. The Node
gateway of the 1.x releases is gone from the repository; its history stays in
[CHANGELOG.md](CHANGELOG.md).

## Editions

One binary, built two ways (the `self-hosted` and `cloud` features of `jian-server`). Channels,
webhooks, machines, public artifact links and MCP over HTTP are in both:

- **Self-hosted** (the default build): adds MCP over stdio, a local process on the gateway's
  machine, and the web panel embedded in the binary.
- **Cloud** (`--no-default-features --features cloud`): no local process, and private addresses are
  refused.

## Run it

Self-hosted, from the image (the data lives in the volume, the panel is on port 4410):

```bash
docker run -v jian-data:/data -p 4410:4410 ghcr.io/lucasaarch/jian-server:0.1.0-rc.1
```

Every release publishes `ghcr.io/lucasaarch/jian-server:<version>` (self-hosted),
`ghcr.io/lucasaarch/jian-server:<version>-cloud` (the Cloud edition) and
`ghcr.io/lucasaarch/jian-relay:<version>`, for amd64 and arm64. A final version also moves `latest`
(and `cloud`); a release candidate (`-rc.N`) is only ever reached by its own tag. The
[release page](https://github.com/lucasaarch/jian/releases) has `jian-remote` for Linux and, for a
final version, the desktop app.

## Repository

```text
bins/jian-server/            The gateway binary
bins/jian-remote/     Jian Remote: pairs a machine with its gateway and runs what it is sent (Linux install script)
bins/jian-relay/      The OAuth relay service
crates/               The Rust core: server, runtime, store, LLM, skills, channels, plugins
apps/jian/   The app: the panel (React, Vite) and its Tauri desktop host
packages/protocol/    TypeScript types generated from crates/jian-protocol
skills/builtin/       The skills every agent starts with
docs/                 Release notes and the Cloud control plane design
.github/workflows/    CI, and the release workflow a version tag runs
```

Channels: WhatsApp, Telegram, Discord, Slack and an API channel. Plugins: GitHub, Linear and MCP
servers.

## Developing it

Rust (the toolchain is pinned in `rust-toolchain.toml`), Node.js 24+ and pnpm 11.9.0. `make` alone
lists the targets.

```bash
make install
make rust-dev
```

`make rust-dev` builds `bins/jian-server` and starts it on `127.0.0.1:4410`, with its data, Postgres and
master key in `.jian-dev/`. [bins/jian-server/README.md](bins/jian-server/README.md) covers the master key, the
tokens and resetting that data. `make rust-check` runs the format, lint and tests of the Rust
workspace.

## Status

Early: Jian 2 is at its first release candidate (0.1.0-rc.1), and interfaces may still change.

Apache 2.0 — see [LICENSE](LICENSE) and [CONTRIBUTING.md](CONTRIBUTING.md).
