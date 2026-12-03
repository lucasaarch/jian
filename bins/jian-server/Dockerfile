# The Rust gateway, with its Postgres inside. Build from the repository root:
#
#   docker build -f bins/jian-server/Dockerfile -t jian-gateway .
#
# The build downloads the Postgres archive that goes into the binary from GitHub, which rate
# limits anonymous callers. Pass a token as a build secret when the build runs where many do
# (CI, a shared NAT); it is not stored in the image:
#
#   docker build -f bins/jian-server/Dockerfile --secret id=github_token,env=GITHUB_TOKEN -t jian-gateway .
#
# Run it with a volume on /data: the cluster, the unpacked server and the password live there.
#
#   docker run -v jian-data:/data -p 4410:4410 jian-gateway
#
# Set DATABASE_URL to use a Postgres you run yourself; the embedded one then does not start.

# cargo-chef compiles the dependencies in their own layer, so a change to the Jian code recompiles
# only Jian. The layer is an ordinary one, which a BuildKit cache (`type=gha`, `type=registry`)
# carries between CI runners; a cache mount would not. The image tag pins the toolchain, and the
# .dockerignore leaves rust-toolchain.toml out (see why there).
FROM rust:1.99.1-bookworm AS chef
RUN cargo install cargo-chef --locked
WORKDIR /src

# recipe.json lists the dependencies and nothing else, so it stays the same while Cargo.lock and
# the manifests do, whatever else changes. The Tauri host (apps/jian/src-tauri) is a workspace
# member: Cargo reads its manifest even though nothing here builds it.
FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# Only the recipe and .cargo come in, so this layer is reused until the dependencies change.
# .cargo/config.toml pins the Postgres that `postgresql_embedded` bundles: it downloads the archive
# here, which is why this step takes the token.
FROM chef AS cook
COPY --from=planner /src/recipe.json recipe.json
COPY .cargo .cargo
# The cook runs twice because waproto's build script writes a file it also lists as an input, so
# Cargo reruns it, and everything above it (the WhatsApp library), on the next invocation. Without
# the second run, that rebuild would land in the `build` stage on every build.
RUN --mount=type=secret,id=github_token \
    if [ -f /run/secrets/github_token ]; then GITHUB_TOKEN="$(cat /run/secrets/github_token)"; export GITHUB_TOKEN; fi \
    && cargo chef cook --release --locked -p jian-server-bin --recipe-path recipe.json \
    && cargo chef cook --release --locked -p jian-server-bin --recipe-path recipe.json

FROM cook AS build
# jian-server's build.rs builds the web panel with pnpm, so the build needs Node and the panel's
# packages (no install scripts: the root one sets up git hooks). They come before the source, so
# the layer holds until the lockfile changes.
COPY --from=node:24-bookworm-slim /usr/local /usr/local
RUN npm install --global pnpm@11.9.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/jian/package.json apps/jian/package.json
COPY packages/protocol/package.json packages/protocol/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts --filter @jian/app...
COPY . .
RUN cargo build --release --locked -p jian-server-bin \
    && cp target/release/jian-server /jian-server

FROM debian:bookworm-slim
# tini is PID 1: it forwards SIGTERM to the gateway and reaps the Postgres processes that outlive
# it, which a gateway as PID 1 would leave as zombies. ca-certificates is for outgoing TLS, and git
# is what imports a skill from a repository.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini ca-certificates git \
    && rm -rf /var/lib/apt/lists/*
# initdb refuses to run as root, so the gateway does not either.
RUN useradd --system --uid 10001 --home-dir /data --shell /usr/sbin/nologin jian \
    && mkdir /data && chown jian:jian /data
COPY --from=build /jian-server /usr/local/bin/jian-server
USER jian
ENV JIAN_DATA_DIR=/data
VOLUME /data
EXPOSE 4410
# Under the 10 s `docker stop` allows: 8 s to drain requests, then the database stops.
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/jian-server"]
CMD ["--addr", "0.0.0.0:4410"]
