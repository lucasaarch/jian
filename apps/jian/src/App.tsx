import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from './components/Button';
import { prepareBots } from './components/bot/loadBots';
import { DesktopUpdater } from './components/DesktopUpdater';
import { Home } from './components/Home';
import { KeepsRunning } from './components/KeepsRunning';
import { StartupScreen } from './components/StartupScreen';
import { TauriWindowControls } from './components/TauriWindowControls';
import { Toolbar } from './components/Toolbar';
import { SignedOut } from './components/welcome/SignedOut';
import { useGatewayMutations, useGatewaySetup } from './hooks/useGatewayApi';
import { useGatewayConnection } from './hooks/useGatewayConnection';
import { useSession } from './hooks/useSession';
import { useTauri } from './hooks/useTauri';
import { useTheme } from './hooks/useTheme';
import {
  drawn,
  sessionCancelSignIn,
  sessionClear,
  sessionRefreshGateway,
  sessionSetOwn,
  sessionSignIn,
} from './platform/desktop';
import { GatewayError, listChannelAccounts, readChannelState } from './platform/gatewayApi';
import { openChatGptAuthorization } from './platform/openExternalUrl';

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : 'The gateway setup could not be read.';
}

export default function App() {
  const { tauri } = useTauri();
  const session = useSession(tauri !== null);
  const signedOut = tauri !== null && session.status === 'ready' && !session.session;
  const gateway = useGatewayConnection(
    tauri !== null,
    session.status === 'ready' ? (session.session?.gatewayUrl ?? null) : null,
  );
  const gatewayUrl = gateway.gatewayUrl;
  const { theme } = useTheme();
  const gatewaySetup = useGatewaySetup(gatewayUrl, gateway.state === 'connected');
  const gatewayMutations = useGatewayMutations(gatewayUrl);

  useEffect(() => {
    if (tauri) {
      void drawn().catch((error: unknown) => {
        console.error('Could not show the Jian Desktop window.', error);
      });
    }
  }, [tauri]);

  // The gateway refused the credential: it is forgotten and Welcome comes back.
  const refused =
    (gateway.error instanceof GatewayError && gateway.error.status === 401) ||
    (gatewaySetup.error instanceof GatewayError && gatewaySetup.error.status === 401);
  useEffect(() => {
    if (tauri && refused) {
      void sessionClear().catch((error: unknown) => {
        console.error('Could not forget the session.', error);
      });
    }
  }, [tauri, refused]);

  const cloudSession =
    session.status === 'ready' && session.session?.kind === 'cloud' ? session.session : null;
  const refreshKey = cloudSession ? `${cloudSession.token}:${cloudSession.gatewayUrl}` : null;
  const refreshAttempt = useRef<string | null>(null);
  const gatewayFailed =
    (gateway.state === 'unavailable' && !refused) || (gatewaySetup.isError && !refused);
  useEffect(() => {
    if (!gatewayFailed) {
      refreshAttempt.current = null;
      return;
    }
    if (!tauri || !refreshKey || refreshAttempt.current === refreshKey) return;
    refreshAttempt.current = refreshKey;
    void sessionRefreshGateway().catch((error: unknown) => {
      console.error('Could not check the Cloud gateway.', error);
    });
  }, [tauri, refreshKey, gatewayFailed]);

  // Behind the startup screen, so the first bot does not keep anyone waiting.
  const [botsReady, setBotsReady] = useState(false);
  useEffect(() => {
    prepareBots()
      // Without them the app still opens, and a bot shows a plain face.
      .catch((error: unknown) => console.error('The bots could not be prepared.', error))
      .finally(() => setBotsReady(true));
  }, []);

  const retryGatewaySetup = () => void gatewaySetup.refetch();

  return (
    <div
      data-theme={theme}
      className="relative flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
    >
      {/* Over every screen, and still while they change. Nothing on macOS, which draws its own. */}
      <div className="absolute top-0 right-0 z-30 flex h-11 items-center pr-4">
        <TauriWindowControls />
      </div>
      <DesktopUpdater enabled={tauri !== null} />
      <KeepsRunning />
      <main className="relative min-h-0 flex-1">
        <AnimatePresence mode="wait" initial={false}>
          {signedOut ? (
            <Screen key="welcome" centered>
              <SignedOut
                onSignIn={sessionSignIn}
                onCancelSignIn={sessionCancelSignIn}
                onUseOwnServer={sessionSetOwn}
              />
            </Screen>
          ) : gateway.state === 'connected' && gatewaySetup.data && botsReady ? (
            <Screen key={`home ${gatewayUrl}`}>
              <Home
                gatewayUrl={gatewayUrl}
                agents={gatewaySetup.data.agents}
                providers={gatewaySetup.data.providers}
                onSaveProvider={gatewayMutations.saveProvider}
                onActivateProvider={gatewayMutations.activateProvider}
                onStartCodexDeviceLogin={gatewayMutations.startCodexDeviceLogin}
                onOpenAuthorizationUrl={openChatGptAuthorization}
                onCreateAgent={gatewayMutations.createAgent}
                onListChannels={(agentId, signal) =>
                  listChannelAccounts(gatewayUrl, agentId, signal)
                }
                onCreateChannel={(agentId, request) =>
                  gatewayMutations.createChannel(agentId, request)
                }
                onPairChannel={gatewayMutations.pairChannel}
                onReadChannel={(id, signal) => readChannelState(gatewayUrl, id, signal)}
              />
            </Screen>
          ) : gateway.state === 'connected' && gatewaySetup.isError ? (
            <Screen key="error" centered>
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
            </Screen>
          ) : (
            <Screen key="startup" centered>
              <StartupScreen gatewayState={gateway.state} onRetry={gateway.retry} />
            </Screen>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}

const settle = [0.23, 1, 0.32, 1] as const;

/** One of the app's screens: the one before draws back and clears before the next settles in. */
function Screen({ centered = false, children }: { centered?: boolean; children: ReactNode }) {
  const still = useReducedMotion() ?? false;

  return (
    <motion.div
      className="absolute inset-0 flex flex-col"
      initial={{ opacity: 0, scale: still ? 1 : 1.02 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{
        opacity: 0,
        scale: still ? 1 : 0.96,
        transition: { duration: still ? 0.12 : 0.32, ease: 'easeIn' },
      }}
      transition={{ duration: still ? 0.12 : 0.6, ease: settle }}
    >
      {centered ? (
        <>
          <Toolbar />
          <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto overscroll-none px-5 py-12 md:px-12">
            {children}
          </div>
        </>
      ) : (
        children
      )}
    </motion.div>
  );
}
