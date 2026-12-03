# Entry point of the repository. Every target delegates: pnpm owns the Node work, Docker
# owns the containers. Nothing is reimplemented here.
# `make` alone prints the list below, built from the `##` comment on each target, so the
# list cannot drift from the targets it describes.

IMAGE ?= ghcr.io/lucasaarch/jian-gateway
WEB_IMAGE ?= ghcr.io/lucasaarch/jian-web
# The version `make release` writes, so a local image and a published one agree.
# The newest release tag; a checkout without tags builds as a developer's image.
VERSION ?= $(or $(patsubst v%,%,$(shell git describe --tags --abbrev=0 2>/dev/null)),0.0.0-dev)
REVISION ?= $(shell git rev-parse HEAD)

COMPOSE := docker compose -f compose.yaml
COMPOSE_DEV := docker compose -f compose.dev.yaml

.DEFAULT_GOAL := help

.PHONY: help install setup up pull down logs ps dev db-up db-stop db-reset changelog check-rust rust-check rust-check-full rust-editions rust-dev rust-dev-reset protocol-gen protocol-check stories \
        check test test-integration lint format build image image-push \
        release rollback test-display image-test-display image-test-inspection image-test-network \
        preview-up preview-down preview-status preview-token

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

setup: ## Write .env with local credentials, mode 0600, printing no secret
	pnpm run setup

##@ Production

up: ## Start the panel, the gateway and the database from compose.yaml
	$(COMPOSE) up -d --wait

pull: ## Fetch the images compose.yaml names, before `make up` on an update
	$(COMPOSE) pull

down: ## Stop the production stack, keeping the volume
	$(COMPOSE) down

logs: ## Follow the production log
	$(COMPOSE) logs -f

ps: ## Show the state of the production containers
	$(COMPOSE) ps

##@ Development

dev: db-up ## Run the gateway on :4310 and the panel on :3000, both reloading
	pnpm run dev

db-up: ## Start the development PostgreSQL on 127.0.0.1:5432
	$(COMPOSE_DEV) up -d --wait postgres

db-stop: ## Stop the development PostgreSQL, keeping its data
	$(COMPOSE_DEV) stop postgres

db-migration: ## Write a migration for what changed in the schema file
	cd apps/gateway && pnpm exec drizzle-kit generate

db-reset: ## Delete the development database volume and start an empty one
	$(COMPOSE_DEV) down -v
	$(COMPOSE_DEV) up -d --wait postgres

##@ Quality

check: ## Lint, panel dead code, typecheck, unit tests, build, contract drift, and the Rust helper
	pnpm run check
	$(MAKE) check-rust

check-rust: ## Format, lint and test the Rust helper for this machine's OS
	cargo fmt --check
	cargo clippy --all-targets --locked -- -D warnings
	# nextest runs every test in its own process and shares one Postgres through .config/nextest.toml;
	# it does not run doctests.
	cargo nextest run --locked
	cargo test --doc --locked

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

test: ## Unit tests, no Docker and no provider
	pnpm run test

test-display: ## Display supervisor tests; Python only, no graphics dependencies
	PYTHONDONTWRITEBYTECODE=1 python3 apps/gateway/test-display-unit.py

test-integration: ## Persistence tests; needs TEST_DATABASE_URL
	pnpm run test:integration

lint: ## Biome, warnings are errors
	pnpm run lint

format: ## Rewrite the formatting Biome expects
	pnpm run format

build: ## Compile the gateway and the panel's standalone server
	pnpm run build

##@ Image

image: ## Build the gateway and web images for this machine's architecture
	docker build -f apps/gateway/Dockerfile \
		--build-arg JIAN_VERSION=$(VERSION) \
		--build-arg JIAN_REVISION=$(REVISION) \
		-t $(IMAGE):$(VERSION) .
	docker build -f apps/web/Dockerfile \
		--build-arg JIAN_VERSION=$(VERSION) \
		--build-arg JIAN_REVISION=$(REVISION) \
		-t $(WEB_IMAGE):$(VERSION) .

image-test-display: ## Real image X11/GL/Vulkan capture, isolation and cleanup; requires Landlock
	docker run --rm --security-opt=no-new-privileges --cap-drop=ALL \
		-v "$(CURDIR)/apps/gateway/test-display.py:/usr/local/libexec/test-display.py:ro" \
		--entrypoint python3 $(IMAGE):$(VERSION) /usr/local/libexec/test-display.py

image-test-inspection: ## Real image page inspection, confined as in production; requires Landlock
	docker run --rm --security-opt=no-new-privileges --cap-drop=ALL \
		-v "$(CURDIR)/apps/gateway/test-inspection.mjs:/app/test-inspection.mjs:ro" \
		--entrypoint node $(IMAGE):$(VERSION) /app/test-inspection.mjs

image-test-network: ## Network tools run without NET_RAW, as on hosts that drop it
	docker run --rm --security-opt=no-new-privileges --cap-drop=ALL --entrypoint sh \
		$(IMAGE):$(VERSION) -c 'ping -c1 -W2 127.0.0.1 && mtr -r -n -c1 127.0.0.1 \
		&& traceroute -n -m1 127.0.0.1 && dig -v && command -v whois'

image-push: ## Push the locally built images; the multi-architecture indexes come from CI
	docker push $(IMAGE):$(VERSION)
	docker push $(WEB_IMAGE):$(VERSION)

##@ Preview

# A pull request or a branch on a Cubeship instance, to try before releasing: an environment of its
# own with a database, from the images .github/workflows/preview.yml builds. PR is a pull request's
# number or a branch's name, and TAG another tag of the images. Needs CUBESHIP_URL and
# CUBESHIP_API_KEY; `node scripts/preview.mjs --help` says the rest.
PREVIEW = node scripts/preview.mjs $(1) '$(PR)' $(if $(TAG),--tag '$(TAG)')

preview-up: ## Deploy a pull request to its own environment, or update it: `make preview-up PR=157`
	@$(call PREVIEW,up)

preview-down: ## Delete a preview, its database included: `make preview-down PR=157`
	@$(call PREVIEW,down)

preview-status: ## Show what a preview is running and where: `make preview-status PR=157`
	@$(call PREVIEW,status)

preview-token: ## Print the host token a preview signs in with: `make preview-token PR=157`
	@$(call PREVIEW,token)

##@ Release

changelog: ## Regenerate CHANGELOG.md from docs/releases
	node scripts/changelog.mjs

# Releasing needs a note and its generated changelog; .github/workflows/publish.yml builds both
# architectures, publishes @jian-ai/remote-control at the same version, packages the desktop app
# at that version for every OS, and publishes the GitHub release with the note and the app in it. The script refuses to tag a dirty tree, a main that is not on
# origin, or a tag that already exists.
rollback: ## Withdraw a release: `make rollback VERSION=1.2.3` (TO=1.2.2 to choose, DELETE=1 to delete its tag)
	@test "$(origin VERSION)" = "command line" || { echo "usage: make rollback VERSION=1.2.3 [TO=1.2.2] [DELETE=1]"; exit 1; }
	gh workflow run rollback.yml -f version=$(VERSION) -f confirm=$(VERSION) -f restore=$(TO) -f delete=$(if $(DELETE),true,false)
	@echo "Rollback of $(VERSION) started: gh run watch \$$(gh run list --workflow rollback.yml --limit 1 --json databaseId --jq '.[0].databaseId')"

release: ## Cut a release: write the note, run `make changelog`, then `make release VERSION=1.2.3`
	@test "$(origin VERSION)" = "command line" || { echo "usage: make release VERSION=1.2.3"; exit 1; }
	node scripts/release.mjs $(VERSION)
