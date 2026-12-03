# Entry point of the repository. Every target delegates: Cargo owns the Rust work, pnpm the
# desktop app's front end and the lint. Nothing is reimplemented here.
# `make` alone prints the list below, built from the `##` comment on each target, so the
# list cannot drift from the targets it describes.

.DEFAULT_GOAL := help

.PHONY: help install check lint format changelog rust-check rust-check-full rust-editions rust-local \
        rust-dev rust-dev-reset stories protocol-gen protocol-check

##@ General

help: ## List the targets
	@awk 'BEGIN { FS = ":.*?## " } \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } \
		/^[a-zA-Z0-9_-]+:.*?## / { printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2 }' \
		$(MAKEFILE_LIST)
	@echo

##@ Setup

install: ## Install the workspace dependencies
	pnpm install --frozen-lockfile

##@ Quality

check: ## Lint, the triage scripts' tests and the changelog, then the Rust workspace
	pnpm run check
	$(MAKE) rust-check

# Without the slow tests: nextest's default profile leaves them out (.config/nextest.toml).
rust-check: ## The Rust workspace: format, clippy, tests and docs, as the rules in crates/AGENTS.md ask
	cargo fmt --all --check
	cargo clippy --workspace --all-targets --locked -- -D warnings
	cargo nextest run --workspace --locked
	cargo test --doc --workspace --locked
	RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --locked
	$(MAKE) rust-editions
	$(MAKE) rust-local

# nextest reads its profile from NEXTEST_PROFILE, so every `cargo nextest run` below takes `ci`.
rust-check-full: ## rust-check with the slow tests too, as CI runs it (nextest's `ci` profile)
	NEXTEST_PROFILE=ci $(MAKE) rust-check

# The default build is self-hosted. Editions compose capabilities such as `channels`,
# `public-artifacts`, and `multi-tenant`; each build below proves what its profile leaves out.
rust-editions: ## The Cloud edition (Linux only): no local process, and a private address is refused
	cargo clippy -p jian-server --no-default-features --features cloud --all-targets --locked -- -D warnings
	cargo nextest run -p jian-server --no-default-features --features cloud --locked -E 'binary(plugin_tools) | binary(mcp_tools) | binary(outbound) | (binary(gateway) & test(/mcp_servers|editions/))'
	# The MCP plugin as the Cloud builds it (HTTP, no stdio: tests/cloud.rs), then with no transport.
	cargo clippy -p jian-plugin-mcp --no-default-features --features mcp-http --all-targets --locked -- -D warnings
	cargo nextest run -p jian-plugin-mcp --no-default-features --features mcp-http --locked
	cargo clippy -p jian-plugin-mcp --no-default-features --all-targets --locked -- -D warnings
	cargo nextest run -p jian-plugin-mcp --no-default-features --locked
	cargo clippy -p jian-plugin-echo --no-default-features --all-targets --locked -- -D warnings
	cargo test -p jian-plugin-echo --no-default-features --locked

rust-local: ## The local edition (the desktop app): no channels, extra users, or public ingress
	cargo clippy --workspace --all-targets --locked --no-default-features --features jian/local -- -D warnings
	cargo nextest run --workspace --locked --no-default-features --features jian/local

# The Rust gateway on its own embedded Postgres, in .jian-dev/ (git-ignored). A DATABASE_URL in the
# environment, or `make rust-dev DATABASE_URL=...`, points it at an external one instead.
RUST_DEV_DIR := $(CURDIR)/.jian-dev
RUST_LOG ?= info,sqlx=warn,jian=debug,jian_server=debug,jian_store=debug
export RUST_LOG

rust-dev: ## Run the Rust gateway and web panel on :4410 with its own Postgres in .jian-dev/
	@mkdir -p $(RUST_DEV_DIR)
	@if cargo watch --version >/dev/null 2>&1; then \
	  exec cargo watch -w Cargo.toml -w Cargo.lock -w crates -w bins -w apps/desktop-tauri/src -w apps/desktop-tauri/index.html -w apps/desktop-tauri/package.json -w apps/desktop-tauri/tsconfig.json -w apps/desktop-tauri/vite.config.ts -w package.json -w pnpm-lock.yaml -w pnpm-workspace.yaml -x 'run -p jian -- --data-dir $(RUST_DEV_DIR)'; \
	else \
	  echo "cargo-watch is not installed, so the gateway will not restart on changes."; \
	  echo "Install it once with: cargo install cargo-watch --locked"; \
	  exec cargo run -p jian -- --data-dir $(RUST_DEV_DIR); \
	fi

rust-dev-reset: ## Delete .jian-dev/ (the dev gateway's database), stopping its Postgres first
	@sh scripts/rust-dev-reset.sh $(RUST_DEV_DIR)

STORIES_PORT ?= 6016

stories: ## Play the desktop stories in WebKit (macOS): `make stories ONLY=agent-list`; STORIES_PORT runs two at once
	@mkdir -p target/stories
	swiftc -O -swift-version 5 apps/desktop-tauri/scripts/stories.swift -o target/stories/run-$(STORIES_PORT)
	@pnpm --filter @jian/desktop-tauri exec storybook dev --port $(STORIES_PORT) --host 127.0.0.1 --ci --no-open \
	  > target/stories/storybook-$(STORIES_PORT).log 2>&1 & sb=$$!; trap 'kill $$sb; lsof -ti tcp:$(STORIES_PORT) -sTCP:LISTEN | xargs kill 2> /dev/null' EXIT; \
	for i in $$(seq 90); do curl -sf http://127.0.0.1:$(STORIES_PORT)/index.json > /dev/null && break; sleep 1; done; \
	STORYBOOK_URL=http://127.0.0.1:$(STORIES_PORT) target/stories/run-$(STORIES_PORT) '$(or $(ONLY),.)'

protocol-gen: ## Regenerate packages/protocol (the TypeScript types) from crates/jian-protocol
	rm -rf packages/protocol/src/generated
	cargo test -p jian-protocol --features ts-export

protocol-check: protocol-gen ## Fail when packages/protocol differs from what the Rust types generate
	git diff --exit-code -- packages/protocol
	@test -z "$$(git ls-files --others --exclude-standard packages/protocol)" || \
	  { echo "packages/protocol has generated files that are not committed:"; git ls-files --others --exclude-standard packages/protocol; exit 1; }
	# check.ts holds messages serde actually wrote; tsc fails when the generated types disagree
	# (skip_serializing_if, serde(with), flatten). npx keeps the Rust CI free of pnpm install;
	# the version follows typescript in the root package.json.
	npx --yes -p typescript@7.0.2 tsc --noEmit -p packages/protocol

lint: ## Biome, warnings are errors
	pnpm run lint

format: ## Rewrite the formatting Biome expects
	pnpm run format

##@ Release

changelog: ## Regenerate CHANGELOG.md from docs/releases
	node scripts/changelog.mjs
