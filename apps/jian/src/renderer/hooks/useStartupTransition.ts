import { useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import type { GatewayConnectionState } from './useGatewayConnection';

// Keep the connected state visible long enough for the checkmark to draw.
const CONNECTED_DISPLAY_MS = 420;

export function useStartupTransition(
  gatewayState: GatewayConnectionState,
  hasCachedCatalog: boolean,
) {
  const reducedMotion = useReducedMotion();
  const [showMain, setShowMain] = useState(false);

  useEffect(() => {
    // After startup, the main screen can keep displaying snapshots during an outage.
    if (showMain || (gatewayState !== 'connected' && !hasCachedCatalog)) return;

    const timer = window.setTimeout(
      () => setShowMain(true),
      reducedMotion || gatewayState !== 'connected' ? 120 : CONNECTED_DISPLAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [gatewayState, hasCachedCatalog, reducedMotion, showMain]);

  return showMain;
}
