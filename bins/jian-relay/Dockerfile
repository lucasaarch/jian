# The Jian OAuth relay. Build from the repository root:
#
#   docker build -f bins/jian-relay/Dockerfile -t jian-relay .
#
# It has no Postgres of its own: give it one with JIAN_RELAY_DATABASE_URL, as the relay's own role
# (see bins/jian-relay/README.md for that and every other variable).
#
#   docker run -p 4420:4420 --env-file relay.env jian-relay
#
# It serves plain HTTP; the platform in front of it ends TLS.

# Dependencies get their own layer, as in bins/jian-server/Dockerfile (see there for why). The two images
# do not share a cook: the relay builds without the embedded Postgres, so its dependencies differ,
# and a joint cook would hand it the Postgres download and the `github_token` secret.
FROM rust:1.99.1-bookworm AS chef
RUN cargo install cargo-chef --locked
WORKDIR /src

# The Tauri host is a workspace member, so Cargo needs its manifest to read the workspace, though
# nothing here builds it.
FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS cook
COPY --from=planner /src/recipe.json recipe.json
COPY .cargo .cargo
RUN cargo chef cook --release --locked -p jian-relay-bin --recipe-path recipe.json

FROM cook AS build
COPY . .
RUN cargo build --release --locked -p jian-relay-bin \
    && cp target/release/jian-relay /jian-relay

FROM debian:bookworm-slim
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/lucasaarch/jian" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.licenses="Apache-2.0"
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
