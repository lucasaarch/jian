# Jian desktop

Run from the workspace root with Node 24 and pnpm 11.

```sh
pnpm install
pnpm protocol:generate
pnpm --filter @jian/app dev
```

`pnpm --filter @jian/app package` builds the renderer and packages the local
gateway, its native PostgreSQL distribution, production dependencies, and
migrations. The app ID is `app.usejian.desktop`. The configured targets are
DMG and ZIP on macOS, NSIS on Windows, and AppImage and DEB on Linux. Build
packages on the target OS and architecture. In development,
`pnpm --filter @jian/app build` followed by `pnpm --filter @jian/app start`
opens the compiled renderer.

The Electron main process loads the renderer at `jian://app` and calls
`LocalGateway.start()` on startup. The launcher uses `utilityProcess.fork()`
to run `apps/jian-gateway/dist/src/main.js` in development and
`resources/gateway/dist/src/main.js` in the packaged app. It retries after
an unexpected exit and shuts the gateway down on quit. The gateway listens
on a loopback port assigned at launch. Its
database lives under the Electron user data directory (`Jian v2` for the packaged
app and `Jian v2 Dev` in development), and the
gateway uses the OS keyring unless a master key is supplied to the process.
The desktop API proxy adds an ephemeral access token kept in the main
process. The renderer uses a sandboxed preload and a same-origin HTTP API
that passes SSE through as a stream.

The renderer mounts an empty React app. Vite runs React Refresh in development
and compiles Tailwind CSS from `src/renderer/styles.css`.

`@jian/protocol` is generated from the v2 Fastify OpenAPI document,
including the SSE event union. After a controller schema change, run
`pnpm protocol:generate`. `pnpm protocol:check` detects drift.
