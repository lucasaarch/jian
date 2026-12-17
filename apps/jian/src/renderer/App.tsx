import { AnimatePresence } from 'motion/react';
import type { DesktopBridge } from '../shared/desktop';
import { LiveVoiceLayer } from './components/chat/LiveVoiceLayer';
import { AppScreen } from './components/startup/AppScreen';
import { AppUpdateNotice } from './components/startup/AppUpdateNotice';
import { LocalGatewayToast } from './components/startup/LocalGatewayToast';
import { StartupScreen } from './components/startup/StartupScreen';
import { Toaster } from './components/ui/Toaster';
import { WorkspaceShell } from './components/workspace/WorkspaceShell';
import { useGatewayConnection } from './hooks/useGatewayConnection';
import { useGatewaySync } from './hooks/useGatewaySync';
import { useKeyboardFocus } from './hooks/useKeyboardFocus';
import { useStartupTransition } from './hooks/useStartupTransition';
import { useTheme } from './hooks/useTheme';
import { useGatewaysStore } from './stores/gatewaysStore';

export function App({ bridge }: { bridge: DesktopBridge }) {
  const { theme } = useTheme();
  useKeyboardFocus();
  const { gatewayState, restart, retry } = useGatewayConnection(bridge);
  useGatewaySync(bridge);
  const remoteConnected = useGatewaysStore(({ gateways }) => {
    for (const gateway of gateways.values()) {
      if (
        gateway.connection.kind === 'remote' &&
        (gateway.status === 'connected' || gateway.status === 'unsupported')
      )
        return true;
    }
    return false;
  });
  const hasCachedCatalog = useGatewaysStore(({ gateways }) => {
    for (const gateway of gateways.values()) {
      if (gateway.hasCachedCatalog) return true;
    }
    return false;
  });
  const startupState = remoteConnected ? 'connected' : gatewayState;
  const showMain = useStartupTransition(startupState, hasCachedCatalog);

  return (
    <div className="relative isolate flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <main className="relative min-h-0 flex-1">
        <LiveVoiceLayer>
          <AnimatePresence initial={false} mode="wait">
            {showMain ? (
              <AppScreen key="main">
                <WorkspaceShell />
              </AppScreen>
            ) : (
              <AppScreen key="startup" centered>
                <StartupScreen gatewayState={startupState} onRetry={retry} />
              </AppScreen>
            )}
          </AnimatePresence>
        </LiveVoiceLayer>
      </main>
      <LocalGatewayToast state={gatewayState} visible={showMain} restart={restart} />
      <AppUpdateNotice bridge={bridge} />
      <Toaster theme={theme} offset={{ top: 56, right: 16 }} />
    </div>
  );
}
