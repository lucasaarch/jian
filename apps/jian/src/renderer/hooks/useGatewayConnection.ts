import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopBridge, GatewayState } from '../../shared/desktop';

export type GatewayConnectionState = 'connecting' | 'connected' | 'unavailable';

type GatewayBridge = Pick<
  DesktopBridge,
  'gatewayState' | 'onGatewayStateChange' | 'restartGateway'
>;

const connectionStates: Record<GatewayState, GatewayConnectionState> = {
  starting: 'connecting',
  ready: 'connected',
  offline: 'unavailable',
};

export function useGatewayConnection(bridge: GatewayBridge) {
  const [gatewayState, setGatewayState] = useState<GatewayConnectionState>('connecting');
  const [retrying, setRetrying] = useState(false);
  const restartInProgress = useRef<Promise<void> | undefined>(undefined);

  useEffect(() => {
    let receivedUpdate = false;
    let mounted = true;
    const unsubscribe = bridge.onGatewayStateChange((state) => {
      receivedUpdate = true;
      setGatewayState(connectionStates[state]);
    });
    void bridge.gatewayState().then(
      (state) => {
        if (mounted && !receivedUpdate) setGatewayState(connectionStates[state]);
      },
      () => {
        if (mounted && !receivedUpdate) setGatewayState('unavailable');
      },
    );
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [bridge]);

  const restart = useCallback(() => {
    if (restartInProgress.current) return restartInProgress.current;
    setRetrying(true);
    restartInProgress.current = restartAndWait(bridge)
      .catch((error: unknown) => {
        setGatewayState('unavailable');
        throw error;
      })
      .finally(() => {
        restartInProgress.current = undefined;
        setRetrying(false);
      });
    return restartInProgress.current;
  }, [bridge]);

  function retry() {
    void restart().catch(() => {
      // The startup screen already reflects the failed connection.
    });
  }

  return {
    gatewayState: retrying ? ('connecting' as const) : gatewayState,
    restart,
    retry,
  };
}

async function restartAndWait(bridge: GatewayBridge) {
  await bridge.restartGateway();
  // Restart acknowledges the process launch. Readiness comes separately from the child.
  await new Promise<void>((resolve, reject) => {
    const unsubscribe = bridge.onGatewayStateChange(check);
    const deadline = setTimeout(
      () => finish(new Error('The local gateway did not reconnect in time.')),
      35_000,
    );
    let settled = false;
    function finish(error?: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      unsubscribe();
      if (error === undefined) resolve();
      else reject(error);
    }
    function check(state: GatewayState) {
      if (state === 'ready') finish();
      if (state === 'offline') finish(new Error('The local gateway did not reconnect.'));
    }
    void bridge.gatewayState().then(check, finish);
  });
}
