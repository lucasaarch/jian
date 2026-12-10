import { AnimatePresence } from 'motion/react';
import type { DesktopBridge } from '../shared/desktop';
import { AppScreen } from './components/AppScreen';
import { StartupScreen } from './components/StartupScreen';
import { Toolbar } from './components/Toolbar';
import { useGatewayConnection } from './hooks/useGatewayConnection';
import { useStartupTransition } from './hooks/useStartupTransition';
import { useTheme } from './hooks/useTheme';

export function App({ bridge }: { bridge: DesktopBridge }) {
  useTheme();
  const { gatewayState, retry } = useGatewayConnection(bridge);
  const showMain = useStartupTransition(gatewayState);

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <main className="relative min-h-0 flex-1">
        <AnimatePresence initial={false} mode="wait">
          {showMain ? (
            <AppScreen key="main">
              <Toolbar />
            </AppScreen>
          ) : (
            <AppScreen key="startup" centered>
              <StartupScreen gatewayState={gatewayState} onRetry={retry} />
            </AppScreen>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
