# The Rust gateway, with its Postgres inside. Build from the repository root:
#
#   docker build -f bins/jian-server/Dockerfile -t jian-server .
#
# The same file builds both editions. EDITION=cloud builds the Cloud's gateway (no local process,
# no web panel, so no Node either); the default is the self-hosted one:
#
#   docker build -f bins/jian-server/Dockerfile --build-arg EDITION=cloud -t jian-server:cloud .
#
# The build downloads the Postgres archive that goes into the binary from GitHub, which rate
# limits anonymous callers. Pass a token as a build secret when the build runs where many do
# (CI, a shared NAT); it is not stored in the image:
#
#   docker build -f bins/jian-server/Dockerfile --secret id=github_token,env=GITHUB_TOKEN -t jian-server .
#
# Run it with a volume on /data: the cluster, the unpacked server and the password live there.
#
#   docker run -v jian-data:/data -p 4410:4410 jian-server
#
# Set DATABASE_URL to use a Postgres you run yourself; the embedded one then does not start.

# `self-hosted` (the default features of jian-server-bin) or `cloud`. Declared before the first
# FROM so that the stage the final image copies from can be chosen by it.
ARG EDITION=self-hosted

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
ARG EDITION
COPY --from=planner /src/recipe.json recipe.json
COPY .cargo .cargo
# The cook runs twice because waproto's build script writes a file it also lists as an input, so
# Cargo reruns it, and everything above it (the WhatsApp library), on the next invocation. Without
# the second run, that rebuild would land in the `build` stage on every build.
# The cook builds the dependencies of the edition that is shipped: another feature set would be
# another set of dependencies, and the build stage would compile them all again.
RUN --mount=type=secret,id=github_token \
    if [ -f /run/secrets/github_token ]; then GITHUB_TOKEN="$(cat /run/secrets/github_token)"; export GITHUB_TOKEN; fi \
    && if [ "$EDITION" = cloud ]; then flags="--no-default-features --features cloud"; else flags=""; fi \
    && cargo chef cook --release --locked -p jian-server-bin $flags --recipe-path recipe.json \
    && cargo chef cook --release --locked -p jian-server-bin $flags --recipe-path recipe.json

# jian-server's build.rs builds the web panel with pnpm in the self-hosted edition, so that build
# needs Node and the panel's packages (no install scripts: the root one sets up git hooks). They
# come before the source, so the layer holds until the lockfile changes. The Cloud has no panel
# and skips all of it.
FROM cook AS build-self-hosted
COPY --from=node:24-bookworm-slim /usr/local /usr/local
RUN npm install --global pnpm@11.9.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/jian/package.json apps/jian/package.json
COPY packages/protocol/package.json packages/protocol/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts --filter @jian/app...
COPY . .
RUN cargo build --release --locked -p jian-server-bin \
    && cp target/release/jian-server /jian-server

FROM cook AS build-cloud
COPY . .
RUN cargo build --release --locked -p jian-server-bin --no-default-features --features cloud \
    && cp target/release/jian-server /jian-server

FROM build-${EDITION} AS build

FROM debian:bookworm-slim
# The release workflow overrides the version and the revision (and the labels, from the tag).
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/lucasaarch/jian" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.licenses="Apache-2.0"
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
