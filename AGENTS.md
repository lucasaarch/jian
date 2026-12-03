# Jian

Self-hosted agent gateway. One trusted owner per installation. Memories, conversations and identity
are per agent; files are shared.
Rust gateway with an embedded PostgreSQL, and a React panel hosted by Tauri on the desktop.

```text
bins/                 The programs: jian (the gateway), jian-remote, jian-relay
crates/               The Rust core libraries; its rules are in crates/AGENTS.md
apps/jian/   The panel (React, Vite) and its Tauri desktop host in src-tauri/
packages/protocol/    TypeScript types generated from crates/jian-protocol
skills/builtin/       Built-in skills, loaded by jian-skills
docs/releases/        One note per release; CHANGELOG.md is generated from them
.github/workflows/   ci.yml checks every push; release.yml publishes a `vX.Y.Z[-rc.N]` tag
docs/cloud-control-plane/  The Cloud's design and its rules
.agents/skills/       How to do the detailed work below
```

## Commands

`make` lists every target.

```bash
make install                 # pnpm dependencies
make rust-dev                # gateway and web panel on :4410, data in .jian-dev/
make rust-check              # format, clippy, tests and docs of the Rust workspace
make rust-check-full         # the same with every slow test, as CI runs them
make rust-editions           # the Cloud edition, as CI runs it
make protocol-check          # packages/protocol matches the Rust types
make version V=0.1.0-rc.1    # one version for the crates, package.json files and the Tauri config
make version-check           # fails when a version file differs from the workspace's
make check                   # the repository's lint and scripts, then rust-check
```

## Rules

**Writing**
- English only in the product: UI, gateway messages, built-in skills, docs, fixtures. Examples use
  fictional names and tests use synthetic credentials.
- Release notes are written for people, through the `release-notes` skill, which runs `humanizer`.
- Comments say why a rule exists, what it guarantees, its units and its traps, not what the code
  says.

**Code**
- Change the Rust types in `crates/jian-protocol`, never `packages/protocol/src/generated`; run
  `make protocol-gen`. Published migrations are immutable.
- The agent is told only what it can do in that run: a tool, skill or reply never points at a tool
  the run does not have.
- Built-in skills are what the agent believes about Jian. A change to a tool, a screen or how Jian
  behaves updates the skill in `skills/builtin` that describes it in the same work.
- Rust follows `crates/AGENTS.md`. Biome formats and lints the TypeScript: two spaces, single
  quotes, semicolons, 100 columns. Keep modules small.

**Tests and verification**
- Test authorization, isolation, persistence, concurrency, delivery and failures with external
  effects. No tests that mirror the implementation, count internal calls or chase coverage.
- Check what the change touches. Do not run `make check` for small changes or close the owner's
  running app to test; CI validates pushes, and the owner validates by hand.
- Report what did not run. Configuring CI is not running it, and a passing test does not show that
  a screen looks right.

**Git**
- Commit, push or release only when asked.
- No AI attribution anywhere: no `Co-Authored-By` trailer or "Generated with" line for any tool, in
  commits or pull requests.

## Traps

- The self-hosted build embeds the web panel: `crates/jian-server/build.rs` builds
  it with pnpm, so that build needs Node and the pnpm dependencies.
- The gateway has no hot reload: `make rust-dev` restarts it on change only with `cargo-watch`.
