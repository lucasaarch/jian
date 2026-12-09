# jian-server (Rust gateway)

The Jian gateway as one binary, with its own Postgres 18 inside. It serves `GET /health`,
`GET /v1/me`, the home's routes and two WebSockets, behind bearer tokens.

## Run the image

```bash
docker run -v jian-data:/data -p 4410:4410 ghcr.io/lucasaarch/jian-server:0.1.0-rc.2
```

The tag is the version of the release. `ghcr.io/lucasaarch/jian-server:latest` follows the newest
final release and never a candidate (`-rc.N`); the Cloud edition is `<version>-cloud` (and `cloud`).
The cluster, the master key and the owner token live in the `/data` volume: keep it. To update,
pull the new tag and start the container on the same volume. Set `DATABASE_URL` to use a Postgres
of your own. To build it yourself, `docker build -f bins/jian-server/Dockerfile .` makes the
self-hosted image and `--build-arg EDITION=cloud` the Cloud's.

## Run it for development

```bash
make rust-dev
```

It builds `bins/jian-server`, starts it on `127.0.0.1:4410` and prints the routes it serves. The first
start unpacks Postgres and creates the cluster, so it takes longer than the next ones.

- **Data** lives in `.jian-dev/` at the repository root (git-ignored): `pgdata/` is the cluster,
  `postgres/` the unpacked server, `password` the superuser's password (mode 0600).
- **Migrations** run at every start, and the single tenant of the install is created once.
- **Restart on change**: with [`cargo-watch`](https://crates.io/crates/cargo-watch) installed
  (`cargo install cargo-watch --locked`) the gateway rebuilds and restarts when `crates/`,
  `bins/` or a manifest changes. Without it, `make rust-dev` says so and runs plain `cargo run`.
- **Logs** follow `RUST_LOG`, `info,sqlx=warn,jian_server_bin=debug,jian_server=debug,jian_store=debug` by default:
  `RUST_LOG=trace make rust-dev`.
- **Reset**: `make rust-dev-reset` stops the Postgres of `.jian-dev/` if it is up and deletes
  that directory, nothing else.
- **After a crash**: if the gateway is killed (`kill -9`, an out-of-memory kill, a restart by
  `cargo watch`), its Postgres keeps running. The next start finds it through
  `pgdata/postmaster.pid`, stops it cleanly (`pg_ctl stop -m fast`) and goes on, or deletes the
  file when that server is gone. It never signals a process that is not the Postgres of that
  data directory.

## Master key for secrets

Provider keys, OAuth tokens and channel credentials are stored encrypted (AES-256-GCM, one data
key per tenant, itself encrypted by a master key). Where the master key comes from, first match
wins:

| Variable | Format |
| --- | --- |
| `JIAN_MASTER_KEYS` + `JIAN_ACTIVE_KEY_ID` | JSON `{"<keyId>": "<base64 of 32 bytes>"}`, as the Node Jian takes it. The active id may be left out when the list has one key. |
| `JIAN_MASTER_KEY` | One key, the base64 of 32 bytes, with the key id `local`, as the desktop app takes it. |
| none | `master.key` in the data directory, generated on the first start (mode 0600 on Unix) and reused after. `make rust-dev` uses `.jian-dev/master.key`. |

The log names the key ids, never a key. **Back the key up with the database**: without it the
secrets cannot be read, and a lost `master.key` is not recoverable.

The `jian-server` binary only starts the gateway; master-key rotation is not available as a
server command.

## Tokens

Every request except `/health` carries `Authorization: Bearer <token>`. The token alone says which
tenant it is; nothing else (header, query, body) is read for that. The database keeps only the
SHA-256 of a token.

| Prefix | Who | Where |
| --- | --- | --- |
| `jo_`... (any string of 32+ characters for the owner) | the owner | `/v1/ws`, `/v1/me` |
| `jrm_` | a machine's worker | `/v1/machines/connect` |
| `jd_` | a phone or other device | `/v1/ws` (cannot issue tokens) |
| `js_` | the owner, by a session the Cloud's control plane asked for | everything the owner token opens; `POST /v1/auth/logout` ends it; see [Homes, not people](#homes-not-people) |

The owner token is `JIAN_API_TOKEN` when set (at least 32 characters). Otherwise it
is generated on the first start into `owner.token` in the data directory (mode 0600 on Unix) and
reused after; `make rust-dev` uses `.jian-dev/owner.token`. The log names the file, never the
token. Machine and device tokens are issued, listed and revoked by the owner over `/v1/ws`; a token
is shown once. A missing or wrong token gets a bare 401, a token of the wrong kind a 403, and
guessing from one address is slowed down with a 429 and `Retry-After`.

## Homes, not people

The gateway knows homes (tenants) and their tokens, not people. A self-hosted install has one
home and one owner, who opens it with the owner token: the panel and the desktop app's "Use your
own server" take the gateway's address and that token. There is no password, no username, no
member and no invitation. In the Cloud, who a person is lives in the control plane, which asks
the store for a session of their home (`js_`, it expires) and ends every session of a home when
it must. A session acts as the owner, like the owner token.

## Editions

There are two editions, `self-hosted` (the default) and `cloud`. Channels, public artifact links,
webhook ingress, machines and MCP over HTTP are in both, so they are not Cargo features.
`public-url` is configuration, not a Cargo feature: it supplies the canonical external address for
links and callbacks.

| Edition | Adds |
| --- | --- |
| `self-hosted` | `mcp-stdio` (runs a command on the gateway machine), a local process, local-machine access (`JIAN_LOCAL_MACHINE`, on by default) |
| `cloud` | Many tenants on one gateway; leaves out stdio, the local process and local-machine access: agents never run commands on the gateway's own machine |

This reference describes the self-hosted profile unless a route or setting is identified as
edition-specific.

## The relay

A Jian relay holds the official app of a provider (its secrets and its webhook) for gateways
that have none of their own. Set `JIAN_RELAY_KEY`, the key the relay issued for this deployment;
the official relay at `https://relay.usejian.app` is the default. Set `JIAN_RELAY_URL` only to use
another relay. The URL is `https`, or `http` on a loopback address only, since the key travels with
every call. Both editions take it.

With a relay, the gateway keeps one WebSocket open to it (`/v1/link`) and dials again with a
growing delay when it drops. Each event the relay delivers becomes a job, and the gateway acks it
only once the job is queued, so an event lost on the way comes back. If the relay closes the link
because the key was revoked, the gateway logs it and stops dialling until it is restarted with
another key. Without a relay the gateway runs as usual; a connect that needs one is refused with
`503 not_configured`.

## Plugin marketplaces

Plugins from Claude Code and Codex marketplaces (GitHub repositories) are read through the Jian
Cloud at `JIAN_CLOUD_URL` (`https://cloud.usejian.app` when not set; `https`, or `http` on a
loopback address only), using the caller's active Jian Cloud session. The gateway never calls
GitHub. Marketplace and plugin endpoints require a connected Jian Cloud account, and the Cloud
only returns content from public GitHub repositories, even when its server token can read private
ones. The Relay is not part of this path; it handles OAuth and event delivery. MCP servers added
by hand work without a Cloud account. A plugin's remote MCP servers are reached at public `https`
addresses only, in both editions.

## Talk to it

```bash
curl -i http://127.0.0.1:4410/health
# {"status":"ok","database":"up"}   (503 and "unavailable" when the database does not answer)
curl -H "Authorization: Bearer $(cat .jian-dev/owner.token)" http://127.0.0.1:4410/v1/me
# {"tenant":"local","kind":"owner","subject":null}
```

`/v1/ws` speaks the client protocol of `jian-protocol` (`ClientMessage` / `ServerMessage`,
TypeScript types in `packages/protocol`). Without a panel, try it with the example client, which
issues a machine (third argument) and lists the machines:

```bash
cargo run -p jian-server --example ws_client -- 127.0.0.1:4410 .jian-dev/owner.token my-laptop
```

Give the printed machine token to a worker (`jian-remote`, gateway `http://127.0.0.1:4410`) and
run the example again without the name: the machine is `online`. With `websocat` the bearer goes
in a header, `websocat -H "Authorization: Bearer $TOKEN" ws://127.0.0.1:4410/v1/ws`, and the first
message is `{"type":"hello","protocolVersion":1}`. A browser cannot set that header; the panel's
own login comes later.

## Slots, several instances and stopping

Tenants are spread over 1024 fixed slots by a stable hash of their id, and each slot is leased to
one gateway instance at a time (`platform.slot_leases`, a 30 s lease renewed every 10 s, timed by
the database's clock). No two instances serve a tenant at once. A self-hosted install is one
instance that takes all 1024 slots when it starts, in one statement; the log says
`slots ... held=1024 target=1024 instances=1`.

Each process publishes its internal address with its lease. The address uses the host IP selected by
the bound socket's network route and its actual port. Set `JIAN_INSTANCE_URL` to an `http` origin
with the reachable port when automatic discovery is unsuitable; it is per process, not a shared
load-balancer URL.

- **A second instance** on the same database takes its half: the first lets go of up to 128 slots
  per renewal until each holds 512, and a socket of a tenant that moves is closed with code `4004`
  (reconnect). Both instances need the same master key and owner token, because each start writes
  the owner token it knows:

  ```bash
  JIAN_API_TOKEN=$(cat .jian-dev/owner.token) JIAN_MASTER_KEY=$(cat .jian-dev/master.key) \
  JIAN_ADDR=127.0.0.1:4411 JIAN_DATA_DIR=.jian-dev-2 \
  DATABASE_URL=postgres://postgres:$(cat .jian-dev/password)@127.0.0.1:<port>/postgres \
    cargo run -p jian-server-bin
  ```

  `<port>` is the fourth line of `.jian-dev/pgdata/postmaster.pid`. Delete `.jian-dev-2/` after.
- **A socket or authenticated HTTP request for another instance's tenant** is forwarded directly to
  the live owner using its published address; the owner authenticates the same credential again.
  Forwarding is one hop only. If there is no live owner, the client socket gets `4004`; an already
  forwarded socket that reaches another non-owner also gets `4004`. The Jian Remote worker retries
  after `4004`.
- **Public routes** such as `/health` and public artifact links can be served by any instance.
- **An instance that dies** stops renewing, and its slots are taken by another one when the lease
  runs out (up to 30 s). It stops serving them before that, on its own monotonic clock.
- **SIGTERM / SIGINT** drains: the instance stops serving tenants (open sockets get `4004`) and
  taking jobs, stops accepting, waits up to 8 s for the jobs that are running, stops the ones
  still running and puts them back in the queue, releases its leases so another instance takes
  the slots on its next round without waiting, and only then stops the embedded Postgres. The log
  shows each step: `stop signal received; draining`, `no longer serving tenants`,
  `job runner stopped aborted=<n>`, `slot leases released released=<n> requeued=<n>`,
  `embedded Postgres stopped`.

## The job queue

Work that must survive a restart (runs, schedules, channel deliveries, webhooks) is a row in
`platform.jobs`, in the same Postgres, and nothing else: no Redis, no separate queue. Each
instance runs the jobs of the slots it owns, so a tenant's jobs and its sockets are on one
instance.

- A job has a `kind` (`run.start`, `channel.deliver`), a JSON `payload` of **ids and small
  parameters, never a secret**, an optional **idempotency key** (the same key for the same tenant
  and kind is one job, also after it ran, until its `done` row is cleaned up) and `max_attempts`
  (default 5).
- Failure: the handler returns a retryable error and the job waits `5 s * 2^(attempt-1)`, capped
  at 15 minutes, lowered by up to half at random, then runs again; after the last attempt, or at
  once for a permanent error, it is `dead` and stays for inspection. A job whose instance dies is
  taken back when its 60 s deadline passes (a slow handler keeps it with a heartbeat every 20 s);
  a late answer from the instance that lost the job is refused.
- The queue is **at-least-once**: a handler's effect must be safe to repeat.
- `done` jobs are deleted after 7 days. Jobs of the old Node gateway's pg-boss are not imported.
- The instance wakes on a Postgres `NOTIFY` when a job is enqueued and polls every second as a
  guarantee (this also takes back the jobs of dead instances). It runs 4 jobs at a time.

**Registering a handler** (for the domains, from M3): implement `jian_server::JobHandler` for a
kind, add it to the `JobRegistry` the binary passes to `JobRunner::start`, and enqueue with
`Database::enqueue_job(&tenant, NewJob::new("kind", json!({ "id": id })).idempotent(key))`. An
instance claims only the kinds it has a handler for. The module docs of `jian-server`'s `jobs`
have an example. Until a domain has one, the binary registers a single `debug.log` kind.

## Another address or another Postgres

The server reads configuration from environment variables only; it does not accept command-line
arguments. The listen address is `JIAN_ADDR`, the data directory is `JIAN_DATA_DIR`, and an
external Postgres URL is `DATABASE_URL`.

```bash
make rust-dev DATABASE_URL=postgres://user:pass@127.0.0.1:5432/jian
```

With a URL the embedded Postgres is not started and `.jian-dev/` is not used. The user must be able
to create roles (`CREATEROLE`) and own the database, because each tenant gets a schema and a role.
A `DATABASE_URL` already exported in your shell is used the same way.

```bash
JIAN_ADDR=127.0.0.1:9000 JIAN_DATA_DIR=./my-data cargo run -p jian-server-bin
```
