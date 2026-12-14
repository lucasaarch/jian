import { listProjectRepositories } from '@jian/protocol';
import { infiniteQueryOptions, type QueryClient } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';
import { gatewayKey } from './gateway';

const projectRepositoriesKey = (gatewayId: string) =>
  [...gatewayKey(gatewayId), 'project-repositories'] as const;

export function projectRepositoriesQuery(gatewayId: string, agentId: string) {
  return infiniteQueryOptions({
    // The current gateway MCP catalog grants integrations per authenticated tenant.
    // Keep renderer data scoped to the selected agent as well as its connection.
    queryKey: [...projectRepositoriesKey(gatewayId), agentId] as const,
    queryFn: ({ signal, pageParam }) =>
      readJson(
        listProjectRepositories({
          ...gatewayRequest(gatewayId, signal),
          query: { page: pageParam },
        }),
      ),
    initialPageParam: 1,
    getNextPageParam: (last, _pages, page) => (last.hasMore && page < 100 ? page + 1 : undefined),
    retry: false,
    staleTime: 60_000,
  });
}

export function resetProjectRepositories(client: QueryClient, gatewayId: string) {
  // Clearing old data (rather than just marking it stale) prevents disconnected
  // account repositories from surviving a reconnect or a token replacement.
  return client.resetQueries({ queryKey: projectRepositoriesKey(gatewayId) });
}
