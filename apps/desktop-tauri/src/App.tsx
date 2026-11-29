import { useEffect } from 'react';
import { Button } from './components/Button';
import { Home } from './components/Home';
import { StartupScreen } from './components/StartupScreen';
import { Toolbar } from './components/Toolbar';
import { useGatewayMutations, useGatewaySetup } from './hooks/useGatewayApi';
import { useGatewayConnection } from './hooks/useGatewayConnection';
import { useTauri } from './hooks/useTauri';
import { useTheme } from './hooks/useTheme';
import { listChannelAccounts, readChannelState } from './platform/gatewayApi';
import { openChatGptAuthorization } from './platform/openExternalUrl';
import { useAppStore } from './stores/appStore';

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : 'The gateway setup could not be read.';
}

export default function App() {
  const { tauri } = useTauri();
  const gateway = useGatewayConnection(tauri !== null);
  const gatewayUrl = gateway.gatewayUrl;
  const { theme } = useTheme();
  const gatewaySetup = useGatewaySetup(gatewayUrl, gateway.state === 'connected');
  const gatewayMutations = useGatewayMutations(gatewayUrl);
  const hasCompletedWelcome = useAppStore((store) =>
    store.completedWelcomeGateways.includes(gateway.gatewayUrl),
  );
  const markWelcomeCompleted = useAppStore((store) => store.markWelcomeCompleted);

  useEffect(() => {
    if (tauri) {
      void tauri.show().catch((error: unknown) => {
        console.error('Could not show the Jian Desktop window.', error);
      });
    }
  }, [tauri]);

  const retryGatewaySetup = () => void gatewaySetup.refetch();

  return (
    <div data-theme={theme} className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <Toolbar />
      <main className="relative min-h-0 flex-1">
        {gateway.state === 'connected' && gatewaySetup.data ? (
          <Home
            key={gatewayUrl}
            gatewayUrl={gatewayUrl}
            agents={gatewaySetup.data.agents}
            mode={gateway.mode}
            providers={gatewaySetup.data.providers}
            welcomeCompleted={hasCompletedWelcome}
            onWelcomeCompleted={() => markWelcomeCompleted(gatewayUrl)}
            onSaveProvider={gatewayMutations.saveProvider}
            onActivateProvider={gatewayMutations.activateProvider}
            onStartCodexDeviceLogin={gatewayMutations.startCodexDeviceLogin}
            onOpenAuthorizationUrl={openChatGptAuthorization}
            onCreateAgent={gatewayMutations.createAgent}
            onListChannels={(agentId, signal) => listChannelAccounts(gatewayUrl, agentId, signal)}
            onCreateChannel={(agentId, request) => gatewayMutations.createChannel(agentId, request)}
            onPairChannel={gatewayMutations.pairChannel}
            onReadChannel={(id, signal) => readChannelState(gatewayUrl, id, signal)}
          />
        ) : (
          <div className="grid h-full place-items-center overflow-y-auto overscroll-none px-5 py-12 md:px-12">
            {gateway.state !== 'connected' ? (
              <StartupScreen gatewayState={gateway.state} onRetry={gateway.retry} />
            ) : gatewaySetup.isError ? (
              <section
                className="grid max-w-md justify-items-center gap-4 text-center"
                role="alert"
              >
                <h1 className="text-2xl font-medium">The gateway is connected.</h1>
                <p className="text-sm leading-relaxed text-muted">
                  {errorMessage(gatewaySetup.error)}
                </p>
                <Button type="button" variant="primary" onClick={retryGatewaySetup}>
                  Try again
                </Button>
              </section>
            ) : (
              <StartupScreen gatewayState="connected" onRetry={gateway.retry} />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
