import type { GatewayMode } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { getGatewayHealth } from '../platform/gatewayApi';
import { useAppStore } from '../stores/appStore';
import { gatewayQueryKeys } from './useGatewayApi';

export type GatewayConnectionState = 'connecting' | 'connected' | 'unavailable';

const STARTUP_TIMEOUT_MS = 20_000;
const RETRY_INTERVAL_MS = 1_000;
export const LOCAL_GATEWAY_URL = 'http://127.0.0.1:4410';

export function useGatewayConnection(isDesktop: boolean): {
  state: GatewayConnectionState;
  retry: () => void;
  gatewayUrl: string;
  mode: GatewayMode;
} {
  const selectedGatewayUrl = useAppStore((store) => store.selectedGatewayUrl);
  const lastConnectedGatewayUrl = useAppStore((store) => store.lastConnectedGatewayUrl);
  const markGatewayConnected = useAppStore((store) => store.markGatewayConnected);
  const gatewayUrl =
    selectedGatewayUrl ??
    lastConnectedGatewayUrl ??
    (isDesktop ? LOCAL_GATEWAY_URL : window.location.origin);
  const startedAt = useRef({ gatewayUrl, time: Date.now() });
  if (startedAt.current.gatewayUrl !== gatewayUrl) {
    startedAt.current = { gatewayUrl, time: Date.now() };
  }

  const healthQuery = useQuery({
    queryKey: gatewayQueryKeys.health(gatewayUrl),
    queryFn: ({ signal }) => getGatewayHealth(gatewayUrl, signal),
    retry: () => Date.now() - startedAt.current.time < STARTUP_TIMEOUT_MS,
    retryDelay: RETRY_INTERVAL_MS,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (healthQuery.isSuccess) markGatewayConnected(gatewayUrl);
  }, [gatewayUrl, healthQuery.isSuccess, markGatewayConnected]);

  const retry = () => {
    startedAt.current = { gatewayUrl, time: Date.now() };
    void healthQuery.refetch();
  };
  const state: GatewayConnectionState =
    healthQuery.isFetching && !healthQuery.data
      ? 'connecting'
      : healthQuery.isError
        ? 'unavailable'
        : healthQuery.isSuccess
          ? 'connected'
          : 'connecting';

  return {
    state,
    retry,
    gatewayUrl,
    mode: healthQuery.data?.mode ?? 'server',
  };
}
