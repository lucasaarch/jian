import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { DesktopBridge } from '../../shared/desktop';
import { startGatewaySync } from '../lib/gateway-sync';

export function useGatewaySync(bridge: DesktopBridge): void {
  const client = useQueryClient();
  useEffect(() => startGatewaySync(bridge, client), [bridge, client]);
}
