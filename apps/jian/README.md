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

## Electron main process

- `src/main/index.ts` configures the profile before taking the single-instance
  lock. Once Electron is ready, it registers the protocol handler and IPC,
  opens the main window, and starts the local gateway. On quit, it waits for
  any gateway restart to finish before stopping the process.
- `src/main/main-window.ts` owns window dimensions, icons, title bar,
  and the sandboxed preload. It loads the renderer at `jian://app`.
- `src/main/desktop-ipc.ts` checks calls from the main window's top-level
  frame, exposes connection management and local gateway restart, and
  dispatches external links. The bridge lists gateway metadata and keeps
  saved tokens in the main process.
- `src/main/protocol.ts` registers the scheme privileges before Electron is
  ready. Renderer API requests use `jian://app/gateways/{gatewayId}`.
  The proxy adds the corresponding bearer token and streams SSE responses.
- `src/main/gateway-registry.ts` registers the local gateway alongside
  remote connections. The registry stores remote origins and OS-encrypted
  tokens in the Electron profile. Remote connections use HTTPS, with HTTP
  available for loopback development.

`LocalGateway` uses `utilityProcess.fork()`
to run `apps/jian-gateway/dist/src/main.js` in development and
`resources/gateway/dist/src/main.js` in the packaged app. It retries after
an unexpected exit and assigns a loopback port on launch. The database lives
under the Electron user data directory (`Jian v2` for the packaged app and
`Jian v2 Dev` in development). The gateway uses the OS keyring unless a
master key is supplied to the process.

## Renderer

The renderer shows the startup screen until a gateway is usable, then
transitions to the empty main screen. It uses the Core Rust theme tokens.
The Zustand theme store
persists the user's choice and follows the operating system in system mode.
Vite uses React Refresh in development and compiles the Tailwind stylesheet.

The macOS ICNS and Windows ICO are copied from Tauri. Linux uses the PNG set
in `build/icons`, including the original 1024 px image from the Tauri ICNS.
The app window uses the matching PNG, and the original logos are in
`src/renderer/assets`.

`@jian/protocol` is generated from the v2 Fastify OpenAPI document,
including the SSE event union. After a controller schema change, run
`pnpm protocol:generate`. `pnpm protocol:check` detects drift.

### Gateway data and client state

- `src/renderer/api` scopes each typed HTTP operation to a gateway ID.
  Use `GatewayHttpError` for HTTP status handling.
- `src/renderer/queries` owns cache keys, query and mutation options, and
  related invalidation. Use options such as `agentsQuery(gatewayId)` with
  `useQuery` and `createAgentMutation(gatewayId)` with `useMutation`.
- Connect or reconnect providers through the commands in
  `src/renderer/queries/providers.ts` to keep credentials out of the
  mutation cache. Start Codex login with `providersApi.startCodexLogin` and
  open the returned `verificationUrl` through the desktop bridge.
- `src/renderer/lib/gateway-sync` starts one live change feed per registered
  gateway. It batches invalidations, refreshes up to three gateways at once,
  and resumes each feed using its own in-memory cursor. A new session takes
  a fresh snapshot. Removing a connection cancels its feed and clears its
  cache, snapshot, and selection.
- The preload request is `GET /v1/catalog`. The gateway returns up to 200
  lightweight agent summaries and 200 provider summaries per connection,
  plus totals. Preload sends the catalog straight to disk. Zustand keeps
  connection status, cache availability, and workspace selection.
- React Query restores individual cached results when a view needs them,
  revalidates observed results in the background, and releases inactive
  results. Conversations, messages, models, and usage load on demand.
- Use `useConversationTurn` for saved turns and `useIsTurnActive` for
  activity scoped by gateway and conversation. Turn streams deliver typed
  events and abort on cancellation or unmount.

Run the connection, proxy, and catalog synchronization tests with
`pnpm --filter @jian/app test:sync`.

### On-disk cache

The Electron main process streams successful reusable gateway JSON reads to
the system cache directory, with separate entries per gateway and profile.
The path on macOS starts at `~/Library/Caches/Jian`. On Windows it starts at
`%LOCALAPPDATA%\Jian\Cache`. On Linux it starts at `$XDG_CACHE_HOME/Jian`
or `~/.cache/Jian`. The app can open from a cached catalog during an outage.

Each profile keeps up to 256 MiB of committed data or 2,048 entries for up
to seven days. Up to four files may be staged concurrently. Responses larger
than 32 MiB still reach the renderer and bypass the cache.
Mutations, health checks, sign-in sessions, and SSE bypass the cache.
Removing a gateway deletes its entries. The cache can be cleared by the
operating system and rebuilt from the gateway.

## Storybook

Run from the workspace root:

```sh
pnpm --filter @jian/app storybook
pnpm --filter @jian/app build-storybook
pnpm --filter @jian/app storybook:install-browser
pnpm --filter @jian/app test-storybook
```

The development catalog runs at `http://127.0.0.1:6006`. Place
`*.stories.tsx` next to reusable components in `src/renderer`. Stories use the
renderer stylesheet, the theme toolbar, generated Docs pages, and an
accessibility panel. The test command runs stories in headless Chromium
without starting the Electron host or the gateway.

To enable IDE sync, set `WEBSTORM_ADDON_STORYBOOK_SYNC_PORT` to the
port provided by WebStorm before starting the catalog.
