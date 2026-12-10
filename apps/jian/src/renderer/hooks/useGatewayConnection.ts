import { useEffect, useState } from 'react';
import type { DesktopBridge, GatewayState } from '../../shared/desktop';

export type GatewayConnectionState = 'connecting' | 'connected' | 'unavailable';

const connectionStates: Record<GatewayState, GatewayConnectionState> = {
  starting: 'connecting',
  ready: 'connected',
  offline: 'unavailable',
};

export function useGatewayConnection(bridge: DesktopBridge) {
  const [gatewayState, setGatewayState] = useState<GatewayConnectionState>('connecting');
  const [retrying, setRetrying] = useState(false);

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

  async function retry() {
    if (retrying) return;
    setRetrying(true);
    try {
      await bridge.restartGateway();
    } catch {
      setGatewayState('unavailable');
    } finally {
      setRetrying(false);
    }
  }

  return {
    gatewayState: retrying ? ('connecting' as const) : gatewayState,
    retry,
  };
}
