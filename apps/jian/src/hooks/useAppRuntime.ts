import { useEffect, useRef, useState } from 'react';
import { prepareBots } from '../components/bot/loadBots';
import { drawn, sessionClear, sessionRefreshGateway } from '../platform/desktop';
import { GatewayError } from '../platform/gatewayApi';
import { useGatewayMutations, useGatewaySetup } from './useGatewayApi';
import { useGatewayConnection } from './useGatewayConnection';
import { useSession } from './useSession';
import { useTheme } from './useTheme';

/** Owns startup state and effects shared by the app's welcome, loading, and home screens. */
export function useAppRuntime() {
  const session = useSession();
  const gateway = useGatewayConnection(
    session.status === 'ready' ? (session.session?.gatewayUrl ?? null) : null,
  );
  const gatewayUrl = gateway.gatewayUrl;
  const { theme } = useTheme();
  const signedOut = session.status === 'ready' && !session.session;
  const gatewaySetup = useGatewaySetup(gatewayUrl, gateway.state === 'connected');
  const gatewayMutations = useGatewayMutations(gatewayUrl);

  useEffect(() => {
    void drawn().catch((error: unknown) => {
      console.error('Could not show the Jian Desktop window.', error);
    });
  }, []);

  const refused =
    (gateway.error instanceof GatewayError && gateway.error.status === 401) ||
    (gatewaySetup.error instanceof GatewayError && gatewaySetup.error.status === 401);
  useEffect(() => {
    if (refused) {
      void sessionClear().catch((error: unknown) => {
        console.error('Could not forget the session.', error);
      });
    }
  }, [refused]);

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
    if (!refreshKey || refreshAttempt.current === refreshKey) return;
    refreshAttempt.current = refreshKey;
    void sessionRefreshGateway().catch((error: unknown) => {
      console.error('Could not check the Cloud gateway.', error);
    });
  }, [refreshKey, gatewayFailed]);

  const [botsReady, setBotsReady] = useState(false);
  useEffect(() => {
    prepareBots()
      .catch((error: unknown) => console.error('The bots could not be prepared.', error))
      .finally(() => setBotsReady(true));
  }, []);

  return {
    session,
    gateway,
    gatewayUrl,
    theme,
    signedOut,
    gatewaySetup,
    gatewayMutations,
    botsReady,
  };
}
