import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { GatewayHttpError } from '../../api/errors';
import { providersApi } from '../../api/providers';
import { gatewayKey } from '../../queries/gateway';
import { refreshProviderAccounts } from '../../queries/providers';

export function useCodexLoginStatus(gatewayId: string, loginId: string | null) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...gatewayKey(gatewayId), 'providers', 'codex-login', loginId] as const,
    queryFn: loginId
      ? ({ signal }) => providersApi.readCodexLogin(gatewayId, loginId, signal)
      : skipToken,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      if (state.data?.status !== 'pending') return false;
      if (state.error instanceof GatewayHttpError && state.error.status < 500) return false;
      return 2_000;
    },
    // Verification happens in the system browser while the desktop window can be unfocused.
    refetchIntervalInBackground: true,
  });

  useEffect(() => {
    if (loginId && query.data?.status === 'connected') {
      void (async () => {
        await window.jian?.clearGatewayCache?.(gatewayId, ['models']).catch(() => {});
        await refreshProviderAccounts(client, gatewayId);
      })();
    }
  }, [client, gatewayId, loginId, query.data?.status]);

  return query;
}
