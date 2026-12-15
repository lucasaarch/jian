# Jian

Jian is a desktop app for running a self-hosted AI agent gateway. Its local gateway stores the
agent's identity, conversations, and memories. Files remain shared within the installation.

## Develop

Use Node.js 24 or newer and pnpm 11.9.0. Install dependencies with `pnpm install`.

```sh
pnpm dev
```

This starts the Jian desktop app. To run the gateway separately for API development, use
`pnpm dev:gateway`.

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm protocol:check
pnpm test:storybook
```

The gateway suite uses temporary embedded PostgreSQL instances. Set `TEST_DATABASE_URL`
to test an external server with permission to create disposable databases. Set
`TEST_REDIS_URL` to exercise replica routing and recovery. Use isolated test services.
See the [gateway guide](apps/jian-gateway/README.md) for deployment and channel setup.

## Repository

- `apps/jian` contains the Electron desktop app and shared panel.
- `apps/jian-gateway` contains the gateway API, runtime, and workers.
- `packages/protocol` contains the generated client contract shared by the apps.

Jian is licensed under Apache 2.0. See [LICENSE](LICENSE) and [CONTRIBUTING.md](CONTRIBUTING.md).
