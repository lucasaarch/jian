# App startup and screen selection

`src/App.tsx` is the entry point for the React panel. It connects the startup runtime to
`AppView`; it should stay a small composition point.

## Responsibilities

- `hooks/useAppRuntime.ts` owns session and gateway state, plus startup effects such as
  showing the Tauri window, recovering rejected credentials, refreshing a Cloud gateway session,
  and preparing bot assets.
- `components/app/AppView.tsx` selects the welcome, home, gateway-error or startup screen and
  passes the data and actions each screen needs.
- `components/app/AppScreen.tsx` owns the transition between top-level screens and the centered
  layout used by welcome, startup and error screens.
- `components/app/AppView.tsx`'s `GatewaySetupError` presents a failed setup request and retries
  loading setup data.
- `components/app/Home.tsx` moves between the first-run flow and the main `AppShell`.
- `components/app/AppShell.tsx` composes the app frame, shell sidebar and route content.
- `components/app/appRoute.ts` resolves the place to one exhaustive route kind and page parameters.
- `components/app/useAppShellModel.ts` composes route state and the smaller hooks used by the shell.
- `components/app/useInspectorHistory.ts`, `useSettingsShortcut.ts`, and
  `useStartPluginExample.ts` each own one independent behavior.
- `components/github/usePullRequestFilters.ts` owns the Pull Requests sidebar's local filters.
- `components/app/AppShellSidebar.tsx` selects the rail and sidebar for the current place.
- `components/app/AppShellPage.tsx` maps the current place to its main page.
- `components/shell/` contains the reusable frame, column toolbars, slots, and back/forward controls.
- Feature folders such as `chat/`, `settings/`, `artifacts/`, `plugins/`, and `github/` own their
  respective pages and feature components. Components at the `components/` root are shared UI or
  app-wide chrome used across those features.

## Startup flow

```text
App
└── useAppRuntime
    ├── desktop session + gateway
    ├── gateway setup + mutations
    └── startup effects
└── AppView
    ├── no desktop session → SignedOut
    ├── connected + setup loaded + bots ready → Home → AppShell
    ├── connected + setup failed → gateway error with retry
    └── otherwise → StartupScreen
```

When changing startup behavior, put external state and effects in `useAppRuntime`; put screen
selection and prop wiring in `AppView`; keep visual transitions in `AppScreen`. `AppShell` owns the
main navigation layout after startup and is separate from these top-level startup screens.

## Navigation

The app currently uses its own `useNavigation` hook, not React Router. It stores a place string and
an in-memory back/forward trail. `lib/places.ts` builds and interprets those strings, including
nested places such as `agent/thread`, `settings/page`, and `github/pull:...`; `appRoute.ts` turns a
place into a discriminated route. Pages navigate by calling `go`; the shell passes the trail to its
toolbar and history gestures. Places are not encoded in the webview address, so they are not deep
links.

The rail and sidebar already use the shell's portal slots. The content page is the `Shell`'s main
child, which keeps the primary column explicit. `AppShellPage` and `AppShellSidebar` receive narrow
props; there is no app-wide provider because their consumers are direct siblings. Add a provider if
navigation or route data needs to reach deeply nested views without crossing explicit boundaries.

The panel is a Tauri desktop app. Vite's only application build is `dist/tauri`; Storybook remains
available as a development tool, but the gateway does not build or serve the panel.

## Desktop boundary

Rust owns the signed-in session and keeps its credential in the system keychain when available. It
also owns native window, updater, tray, and notification operations. The React side asks Rust for
those operations through Tauri commands and events. Route selection, current filters, and open
panels are view state, so they stay in React; moving them to Rust would add a command bridge without
giving them a useful native lifetime or platform behavior.
