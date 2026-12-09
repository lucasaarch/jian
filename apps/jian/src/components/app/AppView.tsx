import { AnimatePresence } from 'motion/react';
import type { useAppRuntime } from '../../hooks/useAppRuntime';
import { errorMessage } from '../../lib/errorMessage';
import { sessionCancelSignIn, sessionSetOwn, sessionSignIn } from '../../platform/desktop';
import { listChannelAccounts, readChannelState } from '../../platform/gatewayApi';
import { openChatGptAuthorization } from '../../platform/openExternalUrl';
import { Button } from '../Button';
import { DesktopUpdater } from '../DesktopUpdater';
import { KeepsRunning } from '../KeepsRunning';
import { TauriWindowControls } from '../TauriWindowControls';
import { SignedOut } from '../welcome/SignedOut';
import { AppScreen } from './AppScreen';
import { Home } from './Home';
import { StartupScreen } from './StartupScreen';

type AppRuntime = ReturnType<typeof useAppRuntime>;

/** Selects the current top-level screen and passes it the services it needs. */
export function AppView({ runtime }: { runtime: AppRuntime }) {
  const { gateway, gatewayUrl, theme, signedOut, gatewaySetup, gatewayMutations, botsReady } =
    runtime;

  const screen = signedOut ? (
    <AppScreen key="welcome" centered>
      <SignedOut
        onSignIn={sessionSignIn}
        onCancelSignIn={sessionCancelSignIn}
        onUseOwnServer={sessionSetOwn}
      />
    </AppScreen>
  ) : gateway.state === 'connected' && gatewaySetup.data && botsReady ? (
    <AppScreen key={`home ${gatewayUrl}`}>
      <Home
        gatewayUrl={gatewayUrl}
        agents={gatewaySetup.data.agents}
        providers={gatewaySetup.data.providers}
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
    </AppScreen>
  ) : gateway.state === 'connected' && gatewaySetup.isError ? (
    <AppScreen key="error" centered>
      <GatewaySetupError error={gatewaySetup.error} onRetry={() => void gatewaySetup.refetch()} />
    </AppScreen>
  ) : (
    <AppScreen key="startup" centered>
      <StartupScreen gatewayState={gateway.state} onRetry={gateway.retry} />
    </AppScreen>
  );

  return (
    <div
      data-theme={theme}
      className="relative flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
    >
      <div className="absolute top-0 right-0 z-30 flex h-11 items-center pr-4">
        <TauriWindowControls />
      </div>
      <DesktopUpdater enabled />
      <KeepsRunning />
      <main className="relative min-h-0 flex-1">
        <AnimatePresence mode="wait" initial={false}>
          {screen}
        </AnimatePresence>
      </main>
    </div>
  );
}

function GatewaySetupError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <section className="grid max-w-md justify-items-center gap-4 text-center" role="alert">
      <h1 className="text-2xl font-medium">The gateway is connected.</h1>
      <p className="text-sm leading-relaxed text-muted">{errorMessage(error)}</p>
      <Button type="button" variant="primary" onClick={onRetry}>
        Try again
      </Button>
    </section>
  );
}
