import {
  AppSettings,
  AppUpdates,
  agentItemsPath,
  agentPath,
  agentSettingsPath,
  CommandsProvider,
  ComputerInUse,
  type GatewayThreadTarget,
  Notifications,
  newChatPath,
  openUpdates,
  ReloadCurtain,
  searchChats,
  settingsOf,
  startAgentCreation,
  ThemeSync,
  useStageShowing,
} from '@jian/ui';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserInspector } from './chrome/browser-panel';
import { useComputerUses } from './chrome/computer-uses';
import { StatusBar, type StatusSlots } from './chrome/status-bar';
import { TitleBar } from './chrome/title-bar';
import { useWindowCommands } from './commands/window-commands';
import { desktop } from './desktop';
import { AddGateway } from './gateways/add-gateway';
import { GatewayPanel } from './gateways/gateway-panel';
import { GatewayPicker } from './gateways/gateway-picker';
import { openIn, openNewChat } from './gateways/navigation';
import { useGateways, useSelectedGateway } from './gateways/use-gateways';
import { appHost, updatesHost } from './settings/hosts';

/**
 * The window: the chats of the gateway and agent in use, the status bar choosing the gateway
 * beneath them, and every setting in overlays above. It opens on the app's own gateway, ready to use.
 */
const tellBrowserShortcuts = (bindings: string[]) => desktop().browser.shortcuts(bindings);

export function App() {
  return (
    <CommandsProvider onBound={tellBrowserShortcuts}>
      <Window />
    </CommandsProvider>
  );
}

function Window() {
  const { gateways, loaded } = useGateways();
  const staged = useStageShowing();
  const { current, select } = useSelectedGateway(gateways);
  // The settings page open, or none while they are closed; they reopen where they were left.
  const [settingsPage, setSettingsPage] = useState<string>();
  const left = useRef('general');
  const [connecting, setConnecting] = useState(false);

  const openSettings = useCallback((page?: string) => setSettingsPage(page ?? left.current), []);

  // A notification leads to its gateway and chat, whichever gateway was showing; the tray to a
  // gateway, a new chat or the chat search there, or a sheet. The place is set before the
  // gateway is selected, so its panel mounts on it.
  useEffect(
    () =>
      desktop().onOpen((target) => {
        if ('sheet' in target) {
          if (target.sheet === 'settings') openSettings();
          else openUpdates({ check: true });
          return;
        }
        if ('path' in target) {
          openIn(target.gatewayId, target.path);
          // A settings address opens that page over the panel too. The ones GitHub's and X's
          // sign-ins link back with are not Settings' any more: the panel sends them on to
          // Plugins itself, query and all, where the connector reads its outcome.
          const page = settingsOf(target.path.split(/[?#]/)[0] ?? '');
          if (page !== undefined) openSettings(page || undefined);
        } else if (target.panel === 'new-chat') openNewChat(target.gatewayId);
        else if (target.panel === 'search-chats') searchChats();
        select(target.gatewayId);
      }),
    [select, openSettings],
  );

  const openThread = useCallback(
    (target: GatewayThreadTarget) => {
      if (target.page === 'global') {
        openIn(target.gatewayId, target.path);
        select(target.gatewayId);
        return;
      }
      if (target.page === 'create') {
        select(target.gatewayId);
        startAgentCreation();
        return;
      }

      const { gatewayId, profileId, sessionId, page } = target;
      const path =
        page === 'reset' || page === 'delete'
          ? `${agentSettingsPath(profileId)}?agentAction=${page}`
          : page === 'memories' ||
              page === 'skills' ||
              page === 'learning' ||
              page === 'schedules' ||
              page === 'channels' ||
              page === 'contacts'
            ? agentItemsPath(profileId, page)
            : page === 'settings'
              ? agentSettingsPath(profileId)
              : page === 'agent'
                ? agentPath(profileId, 'sessions')
                : sessionId
                  ? agentPath(profileId, `sessions/${encodeURIComponent(sessionId)}`)
                  : newChatPath(profileId);
      openIn(gatewayId, path);
      select(gatewayId);
    },
    [select],
  );

  // The notification of a ready release leads to the update sheet.
  useEffect(() => desktop().updates.onShow(() => openUpdates()), []);
  const settings = {
    open: settingsPage !== undefined,
    page: settingsPage ?? left.current,
    onOpenChange: (open: boolean) => (open ? openSettings() : setSettingsPage(undefined)),
    onPageChange: (page: string) => {
      left.current = page;
      setSettingsPage(page);
    },
  };
  const connect = useCallback(() => setConnecting(true), []);
  // Where the gateway in use draws its own words into the status bar.
  const [slots, setSlots] = useState<StatusSlots>({ start: null, end: null });
  const slotRefs = useMemo(
    () => ({
      start: (start: HTMLElement | null) => setSlots((current) => ({ ...current, start })),
      end: (end: HTMLElement | null) => setSlots((current) => ({ ...current, end })),
    }),
    [],
  );
  const uses = useComputerUses(gateways);
  const mac = desktop().platform === 'darwin';
  useWindowCommands({
    openSettings,
    gateways,
    current,
    select,
    connect,
    restartLocal: () => void desktop().local.restart(),
  });

  if (!loaded) return null;

  return (
    <div
      // An app, not a page: it never scrolls as a whole, not even to show something that spills
      // out of a pane. Clip, unlike hidden, cannot be scrolled by focus or script either.
      className="relative flex h-dvh flex-col overflow-clip bg-canvas"
      // Windows and Linux draw the window's buttons over the top right: what sits there keeps clear.
      // --chrome-end adds the Inspector's button beside them, for a screen whose header is in the
      // title bar. The button is 1.75rem wide, 0.5rem from the edge; a header adds its own 1.25rem,
      // so 1.5rem here leaves about 1rem between the header's last button and the icon.
      style={
        {
          '--window-controls': mac ? '0px' : '6rem',
          '--chrome-end': 'calc(var(--window-controls) + 1.5rem)',
        } as CSSProperties
      }
    >
      <TitleBar gateway={current} />
      {/* Layout containment makes this area the box the panel's fixed pieces are placed in. */}
      <BrowserInspector hidden={settings.open || connecting || staged}>
        <div
          className={`flex min-h-0 min-w-0 flex-1 flex-col [contain:layout] ${staged ? 'z-10' : ''}`}
        >
          {current ? (
            <GatewayPanel
              key={current.id}
              gateway={current}
              gateways={gateways}
              openThread={openThread}
              settings={settings}
              slots={slots}
            />
          ) : null}
        </div>
      </BrowserInspector>
      {/* Always in its place, a stage drawn over it: taking it away would move everything above
          the moment a stage came or went. Under one it is out of reach of the keyboard too. */}
      <div className="contents" inert={staged}>
        <StatusBar
          gateway={
            <GatewayPicker
              gateways={gateways}
              {...(current ? { current } : {})}
              select={select}
              connect={connect}
            />
          }
          computer={<ComputerInUse uses={uses} open={() => openSettings('machines')} />}
          slots={slotRefs}
          openSettings={() => openSettings()}
        />
      </div>
      {/* With a gateway in use, its panel draws the settings, where that gateway can be read. */}
      {!current && <AppSettings {...settings} host={appHost} />}
      <AddGateway
        open={connecting}
        onOpenChange={setConnecting}
        added={(gateway) => select(gateway.id)}
      />
      <AppUpdates host={updatesHost} />
      <ThemeSync />
      <Notifications />
      <ReloadCurtain />
    </div>
  );
}
