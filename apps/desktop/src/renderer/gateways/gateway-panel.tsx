import type { Profile } from '@jian/contracts';
import {
  AppSettings,
  ChatsApp,
  connectGateway,
  type GatewayConnection,
  GatewayThreads,
  type GatewayThreadTarget,
  NavigationProvider,
  QueryProvider,
  type ThisMachine,
  useGatewayOnline,
  WorkspaceRail,
} from '@jian/ui';
import { type ReactNode, useMemo, useState, useSyncExternalStore } from 'react';
import {
  type GatewaySummary,
  gatewayOrigin,
  LOCAL_GATEWAY_ID,
  STATUS_SAID,
} from '../../shared/bridge';
import { desktop } from '../desktop';
import { appHost, gatewaySettings } from '../settings/hosts';
import { useThisComputer } from '../settings/this-computer';
import { navigationFor } from './navigation';
import { Incompatible, LocalFailed, Unreachable } from './states';

/**
 * One gateway, as the window shows it: its agents' chats, the agent chooser at the sidebar's
 * foot. The app remounts it for another gateway (its key is the gateway's id): each starts with
 * its own cache and connection, and returns to its own place.
 */
export function GatewayPanel({
  gateway,
  gateways,
  openThread,
  settings,
  selectGateway,
  addGateway,
}: {
  gateway: GatewaySummary;
  gateways: GatewaySummary[];
  openThread: (target: GatewayThreadTarget) => void;
  /** The app's settings, opened from anywhere in the window and drawn here with this gateway's. */
  settings: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    page: string;
    onPageChange: (page: string) => void;
  };
  selectGateway: (id: string) => void;
  addGateway: () => void;
}) {
  // Before the first query this panel makes: every request goes to the main process, which
  // signs it for this gateway. Web Push is off, since the app shows system notifications itself.
  useState(() => connectGateway(connectionFor(gateway)));
  const threadGateways = useMemo(
    () =>
      gateways.map((item) => ({
        id: item.id,
        name: item.name,
        connection: connectionFor(item),
        available: item.status === 'online' || (item.status === 'connecting' && Boolean(item.url)),
        status: STATUS_SAID[item.status],
        state: item.status,
        local: item.local,
      })),
    [gateways],
  );
  const settingsGateways = threadGateways.map((item) => ({
    ...item,
    available: item.state === 'online',
  }));
  const threadTree = (profileId?: string, rows?: ReactNode, profiles?: Profile[]) => (
    <GatewayThreads
      gateways={threadGateways}
      activeGatewayId={gateway.id}
      activeProfileId={profileId}
      activeThreads={rows}
      activeProfiles={profiles}
      open={openThread}
    />
  );
  const memory = navigationFor(gateway.id);
  // The whole address, query included: the panel reads the query, the screens the path.
  const href = useSyncExternalStore(memory.subscribe, memory.current);
  const navigation = useMemo(() => memory.navigation(href), [memory, href]);
  // Out of reach — seen not answering, or the app's own still starting with no address yet —
  // the panel shows what it kept and waits for it. One still being reached is asked at once: a
  // read held until the first look would leave whatever was never kept loading meanwhile.
  const thisComputer = useThisComputer(gateway);
  const thisMachine = useMemo<ThisMachine>(
    () => ({
      pickFolder: () => desktop().pickFolder(),
      machineId: thisComputer?.machineId ?? null,
      ownGateway: gateway.id === LOCAL_GATEWAY_ID,
    }),
    [thisComputer?.machineId, gateway.id],
  );
  useGatewayOnline(
    gateway.status !== 'offline' && !(gateway.status === 'connecting' && !gateway.url),
  );
  const unavailable =
    gateway.status === 'incompatible' ? (
      <Incompatible gateway={gateway} />
    ) : gateway.local && gateway.failure && gateway.status !== 'online' ? (
      <LocalFailed failure={gateway.failure} />
    ) : navigation.pathname === '/sign-in' ? (
      <Unreachable gateway={gateway} retry={() => memory.go('/')} />
    ) : null;

  const directory = {
    gateways: threadGateways,
    active: gateway.id,
    open: (gatewayId: string, path: string) => openThread({ gatewayId, page: 'global', path }),
  };
  if (unavailable && !/^\/(artifacts|plugins)(\/|$)/.test(navigation.pathname)) {
    return (
      <>
        <div className="flex min-h-0 flex-1">
          <NavigationProvider navigation={navigation}>
            <WorkspaceRail
              settingsOpen={settings.open}
              onSettings={() => settings.onOpenChange(true)}
              onLeaveSettings={() => settings.onOpenChange(false)}
            />
          </NavigationProvider>
          <aside
            aria-label="Gateway chats"
            data-chat-sidebar
            className="flex w-(--sidebar-width) shrink-0 flex-col border-r border-line bg-sidebar pt-(--chrome-top)"
          >
            {threadTree()}
          </aside>
          <div className="min-w-0 flex-1">{unavailable}</div>
        </div>
        <NavigationProvider navigation={navigation}>
          <AppSettings
            {...settings}
            host={appHost}
            connectedGateways={gateways.map(gatewaySettings)}
            onAddGateway={addGateway}
            onSelectGateway={selectGateway}
            gateways={settingsGateways.map((item) =>
              item.id === gateway.id ? { ...item, available: false } : item,
            )}
            gateway={{ ...gatewaySettings(gateway), ...(thisComputer ? { thisComputer } : {}) }}
          />
        </NavigationProvider>
      </>
    );
  }

  return (
    // Everything read from this gateway is kept on this computer, as a messaging app keeps its
    // chats: it opens at once, and still reads while the gateway cannot be reached.
    <QueryProvider keep={{ key: gateway.id, release: desktop().version }}>
      <NavigationProvider navigation={navigation}>
        <ChatsApp
          directory={directory}
          thisMachine={thisMachine}
          threadTree={threadTree}
          settingsOpen={settings.open}
          onSettings={() => settings.onOpenChange(true)}
          onLeaveSettings={() => settings.onOpenChange(false)}
        />
        <AppSettings
          {...settings}
          gateways={settingsGateways}
          connectedGateways={gateways.map(gatewaySettings)}
          onAddGateway={addGateway}
          onSelectGateway={selectGateway}
          host={appHost}
          gateway={{ ...gatewaySettings(gateway), ...(thisComputer ? { thisComputer } : {}) }}
        />
      </NavigationProvider>
    </QueryProvider>
  );
}

function connectionFor(gateway: GatewaySummary): GatewayConnection {
  return {
    origin: gatewayOrigin(gateway.id),
    publicOrigin: gateway.url,
    headers: {},
    credentials: 'same-origin',
    push: false,
    credential: 'host',
    host: 'desktop',
  };
}
