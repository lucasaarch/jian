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
  frame, exposes gateway status and restart, and dispatches external links.
  Update `src/shared/desktop.ts` and `src/preload/index.ts` when adding a
  capability to the renderer bridge.
- `src/main/protocol.ts` registers the scheme privileges before Electron is
  ready. Its handler serves renderer assets and proxies allowed gateway
  routes. The proxy adds the access token in the main process and streams SSE
  responses through to the renderer.

`LocalGateway` uses `utilityProcess.fork()`
to run `apps/jian-gateway/dist/src/main.js` in development and
`resources/gateway/dist/src/main.js` in the packaged app. It retries after
an unexpected exit and assigns a loopback port on launch. The database lives
under the Electron user data directory (`Jian v2` for the packaged app and
`Jian v2 Dev` in development). The gateway uses the OS keyring unless a
master key is supplied to the process.

## Renderer

The renderer shows the startup screen while the local gateway connects,
then transitions to the empty main screen. It uses the same theme tokens
and React Query defaults as the Core Rust app. The Zustand theme store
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

- `src/renderer/api` contains the typed HTTP operations. Use its
  `GatewayHttpError` status for API error handling. The renderer calls
  `jian://app`, and the Electron protocol adds the local access token.
- `src/renderer/queries` owns cache keys, query and mutation options, and
  related invalidation. Use options such as `agentsQuery()` with `useQuery`
  and `createAgentMutation()` with `useMutation`. Nullable IDs disable
  queries until the relevant selection exists.
- Use `connectProvider(queryClient, input)` and
  `reconnectProvider(queryClient, id, input)` for credential writes.
  These commands refresh accounts and model lists while keeping credentials
  out of the mutation cache. Start Codex login with `providersApi.startCodexLogin`,
  open the returned `verificationUrl` through the desktop bridge, and pass
  the login ID to `useCodexLoginStatus` while the sign-in UI is open.
- Use `useConversationTurn` for saved turns. It delivers typed stream events
  as they arrive and aborts the request on cancellation or unmount.
  The hook invalidates history and usage after a turn that reached a conversation.
- Use scalar Zustand selectors for theme, workspace selection and active turns.
  Server data stays in React Query. The activity store tracks identifiers for
  in-flight turns and discards each record when the request ends.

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
