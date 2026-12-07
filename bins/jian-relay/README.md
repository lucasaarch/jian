# jian-relay (the OAuth relay)

The service that holds Jian's own app secrets (the GitHub App, the Linear and Slack apps) so a
gateway never has to. It runs the OAuth exchanges and refreshes, mints GitHub installation tokens
and delivers provider webhooks to gateways over their `/v1/link` socket. The library is
`crates/jian-relay`; this binary reads the environment, builds the provider registry and serves it.

At start it migrates the `relay` schema, then serves the relay's routes and `GET /health` (200
while the database answers, 503 when it does not). SIGTERM or SIGINT stops it: it stops accepting,
gives requests 8 seconds to finish and exits 0.

It serves plain HTTP: put it behind something that ends TLS. Its own outgoing TLS (providers,
Postgres) is rustls with ring.

## Configuration

Required, or it does not start:

| Variable | What |
| --- | --- |
| `JIAN_RELAY_DATABASE_URL` | Its Postgres, as its own role (see below): `postgres://jian_relay:…@db.example/jian_relay`. |
| `JIAN_RELAY_PUBLIC_ORIGIN` | Where it is reached, an origin with no path: `https://relay.example`. Callback and webhook URLs are built on it. |
| `JIAN_RELAY_STATE_SECRET` | At least 32 bytes of random text. It signs the state of every sign-in; changing it voids the sign-ins in flight. |

Optional: `JIAN_RELAY_LISTEN` (`host:port`, `127.0.0.1:4420` by default, `0.0.0.0:4420` in the
image) and `RUST_LOG` (`info` by default).

A provider is served only when all of its variables are set. With none set it is not configured;
with some set the log names the missing ones (never a value). Either way its routes answer 404
`unknown_provider`, "this provider is not configured on this relay", and the others work.

| Provider | Variables |
| --- | --- |
| GitHub | `JIAN_RELAY_GITHUB_APP_ID`, `JIAN_RELAY_GITHUB_APP_SLUG`, `JIAN_RELAY_GITHUB_CLIENT_ID`, `JIAN_RELAY_GITHUB_CLIENT_SECRET`, `JIAN_RELAY_GITHUB_PRIVATE_KEY`, `JIAN_RELAY_GITHUB_WEBHOOK_SECRET` |
| Linear | `JIAN_RELAY_LINEAR_CLIENT_ID`, `JIAN_RELAY_LINEAR_CLIENT_SECRET`, `JIAN_RELAY_LINEAR_WEBHOOK_SECRET` |
| Slack | `JIAN_RELAY_SLACK_CLIENT_ID`, `JIAN_RELAY_SLACK_APP_ID`, `JIAN_RELAY_SLACK_CLIENT_SECRET`, `JIAN_RELAY_SLACK_SIGNING_SECRET` |

`JIAN_RELAY_GITHUB_PRIVATE_KEY` is the App's PEM, with its line breaks or on one line with `\n`.
A GitHub App whose key cannot sign stops the relay at start.

Each app's registration points at the relay: callback `{origin}/v1/callback/{provider}` and
webhook (Slack: Events API request URL) `{origin}/v1/webhook/{provider}`, with `github`,
`linear` or `slack` as the provider.

For Linear the application is an OAuth app made in Linear's settings (Settings, API, OAuth
applications) by whoever runs the relay; its client id and secret and its webhook signing secret
are the three variables above. Gateways never see them: an owner connects Linear in the panel and
signs in with this application. The relay asks for `read,write,issues:create,comments:create`,
and adds `app:assignable,app:mentionable` with `actor=app` when the account is made to act as an
app.

A gateway's relay key is issued with the origin of that gateway's public URL
(`JIAN_PUBLIC_URL`). After a sign-in the relay sends the browser to that gateway's own page,
`{public URL}/v1/public/plugin-callback`, which finishes the connect; a `returnTo` under any other
origin is refused.

## The database role

The relay connects as a role of its own, which owns the `relay` schema and every table in it. The
relay creates the schema at its first start and revokes PUBLIC's privileges on it, so no other role
(a gateway's tenant roles included) can read it. Create the role and its database once, as a
superuser:

```sql
CREATE ROLE jian_relay LOGIN PASSWORD '…';
CREATE DATABASE jian_relay OWNER jian_relay;
REVOKE CONNECT, TEMPORARY ON DATABASE jian_relay FROM PUBLIC;
```

On a server shared with other databases, give it only its own. Do not run the relay as a superuser:
it would own the schema, and a later start as `jian_relay` could not migrate it.

## Image

Every release publishes it as `ghcr.io/lucasaarch/jian-relay:<version>` for amd64 and arm64; `latest`
follows the newest final release, never a release candidate.

```bash
docker run -p 4420:4420 --env-file relay.env ghcr.io/lucasaarch/jian-relay:0.1.0-rc.2
```

To build it yourself:

```bash
docker build -f bins/jian-relay/Dockerfile -t jian-relay .
```
