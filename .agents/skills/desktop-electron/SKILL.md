---
name: desktop-electron
description: Use when changing the Jian V2 Electron host, preload bridge, native browser, or gateway transport in apps/jian.
---

# Desktop Electron

`apps/jian` runs the V2 renderer and launches `apps/jian-gateway` locally. The app
also connects to registered remote V2 gateways. Keep the implementations separate
and use generated `@jian/protocol` as their HTTP and event contract.

## Follow the process boundaries

- `src/main/index.ts` starts the app and local gateway. `src/main/main-window.ts`
  owns the sandboxed window and loads `jian://app`. Keep context isolation and
  sandboxing enabled and Node integration disabled.
- Declare host capabilities in `src/shared/desktop.ts` or `src/shared/browser.ts`
  and expose individual operations from `src/preload/index.ts` through
  `window.jian`. Implement handlers in `src/main/desktop-ipc.ts` or
  `src/main/browser/ipc.ts`. Validate the sender and inputs in the main process,
  keep tokens there, and return cleanup functions for subscriptions.
- Use `src/renderer/api/client.ts` and typed API adapters for gateway calls.
  `src/main/protocol.ts` dispatches the scheme and `src/main/gateway-proxy.ts`
  selects the gateway, adds its token, and forwards the request. Check the proxy
  when adding a path outside its supported routes. Preserve gateway isolation,
  cancellation, and streaming. Keep mutations and streams out of the disk cache.
- Native browser IPC and views live in `src/main/browser`. The renderer browser
  UI and viewport ownership are in `src/renderer/components/workspace/browser`.

## Run what changed

Use `pnpm --filter @jian/app dev` from the repository root. It builds the local
gateway and starts Electron. Use `pnpm --filter @jian/app test:sync` for Node
tests covering gateway or host behavior, and `pnpm --filter @jian/app build` to
check bundling. Exercise native capabilities in Electron when possible and
report which host behavior you verified.
