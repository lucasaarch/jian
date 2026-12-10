import { useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import type { GatewayConnectionState } from './useGatewayConnection';

// Keep the connected state visible long enough for the checkmark to draw.
const CONNECTED_DISPLAY_MS = 420;

export function useStartupTransition(gatewayState: GatewayConnectionState) {
  const reducedMotion = useReducedMotion();
  const [showMain, setShowMain] = useState(false);

  useEffect(() => {
    if (gatewayState !== 'connected') {
      setShowMain(false);
      return;
    }

    const timer = window.setTimeout(
      () => setShowMain(true),
      reducedMotion ? 120 : CONNECTED_DISPLAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [gatewayState, reducedMotion]);

  return gatewayState === 'connected' && showMain;
}
