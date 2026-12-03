# The Jian OAuth relay. Build from the repository root:
#
#   docker build -f bins/jian-relay/Dockerfile -t jian-relay .
#
# It has no Postgres of its own: give it one with JIAN_RELAY_DATABASE_URL, as the relay's own role
# (see bins/jian-relay/README.md for that and every other variable).
#
#   docker run -p 4420:4420 --env-file relay.env jian-relay
#
# It serves plain HTTP; the platform in front of it ends TLS. BuildKit reads Dockerfile.dockerignore
# beside this file instead of the repository's .dockerignore (see why there).

FROM rust:1.99.1-bookworm AS build
WORKDIR /src
# Only what the Cargo workspace needs. The Tauri host is a workspace member, so its manifest must
# be there for Cargo to read the workspace, though nothing here builds it.
COPY Cargo.toml Cargo.lock ./
COPY .cargo .cargo
COPY crates crates
COPY bins bins
COPY apps/jian/src-tauri apps/jian/src-tauri
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p jian-relay-bin \
    && cp target/release/jian-relay /jian-relay

FROM debian:bookworm-slim
# tini is PID 1 and forwards SIGTERM to the relay; ca-certificates is for outgoing TLS (providers
# and a Postgres reached over TLS).
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin jian-relay
COPY --from=build /jian-relay /usr/local/bin/jian-relay
USER jian-relay
ENV JIAN_RELAY_LISTEN=0.0.0.0:4420
EXPOSE 4420
# Under the 10 s `docker stop` allows: 8 s to drain requests, then the process exits.
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/jian-relay"]
