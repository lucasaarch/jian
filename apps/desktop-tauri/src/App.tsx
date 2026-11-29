import { useEffect, useState } from 'react';
import { Button } from './components/Button';
import { StartupScreen } from './components/StartupScreen';
import { Toolbar } from './components/Toolbar';
import { Welcome } from './components/Welcome';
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
  const [completedWelcomeUrl, setCompletedWelcomeUrl] = useState<string | null>(null);

  useEffect(() => {
    if (tauri) {
      void tauri.show().catch((error: unknown) => {
        console.error('Could not show the Jian Desktop window.', error);
      });
    }
  }, [tauri]);

  useEffect(() => {
    setCompletedWelcomeUrl((current) => (current === gatewayUrl ? current : null));
  }, [gatewayUrl]);

  const retryGatewaySetup = () => void gatewaySetup.refetch();

  const completeWelcome = () => {
    markWelcomeCompleted(gateway.gatewayUrl);
    setCompletedWelcomeUrl(gateway.gatewayUrl);
  };

  return (
    <div data-theme={theme} className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <Toolbar />
      <main className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none">
        <div className="grid min-h-full place-items-center px-5 py-12 md:px-12">
          {gateway.state !== 'connected' ? (
            <StartupScreen gatewayState={gateway.state} onRetry={gateway.retry} />
          ) : gatewaySetup.isPending || (gatewaySetup.isFetching && !gatewaySetup.data) ? (
            <StartupScreen gatewayState="connected" onRetry={gateway.retry} />
          ) : gatewaySetup.isError ? (
            <section className="grid max-w-md justify-items-center gap-4 text-center" role="alert">
              <h1 className="text-2xl font-medium">The gateway is connected.</h1>
              <p className="text-sm leading-relaxed text-muted">
                {errorMessage(gatewaySetup.error)}
              </p>
              <Button type="button" variant="primary" onClick={retryGatewaySetup}>
                Try again
              </Button>
            </section>
          ) : gatewaySetup.data &&
            (!hasCompletedWelcome || completedWelcomeUrl === gateway.gatewayUrl) ? (
            <Welcome
              gatewayUrl={gateway.gatewayUrl}
              agents={gatewaySetup.data.agents}
              mode={gateway.mode}
              providers={gatewaySetup.data.providers}
              onSaveProvider={gatewayMutations.saveProvider}
              onActivateProvider={gatewayMutations.activateProvider}
              onStartCodexDeviceLogin={gatewayMutations.startCodexDeviceLogin}
              onOpenAuthorizationUrl={openChatGptAuthorization}
              onCreateAgent={gatewayMutations.createAgent}
              onListChannels={(agentId, signal) =>
                listChannelAccounts(gateway.gatewayUrl, agentId, signal)
              }
              onCreateChannel={(agentId, request) =>
                gatewayMutations.createChannel(agentId, request)
              }
              onPairChannel={gatewayMutations.pairChannel}
              onReadChannel={(id, signal) => readChannelState(gateway.gatewayUrl, id, signal)}
              onComplete={completeWelcome}
            />
          ) : gatewaySetup.data && gatewaySetup.data.agents.length > 0 ? (
            <section className="grid max-w-2xl justify-items-center gap-5 text-center">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Jian</p>
              <h1 className="text-4xl leading-tight font-medium tracking-tight sm:text-6xl">
                {gatewaySetup.data.agents[0]?.name} is ready.
              </h1>
              <p className="max-w-lg text-sm leading-relaxed text-muted">
                Your gateway is connected. The existing-agent workspace is the next step.
              </p>
            </section>
          ) : (
            <section aria-labelledby="welcome-title" className="w-full max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Jian</p>
              <h1
                id="welcome-title"
                className="my-6 max-w-[12ch] text-5xl leading-none md:text-7xl"
              >
                A home for your agents.
              </h1>
              <p className="max-w-xl leading-relaxed text-muted">
                Your workspace is ready. The Jian gateway is connected.
              </p>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
