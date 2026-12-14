import { listProjectRepositories } from '@jian/protocol';
import { infiniteQueryOptions, type QueryClient } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';
import { GatewayHttpError } from '../api/errors';
import { gatewayKey } from './gateway';

const projectRepositoriesKey = (gatewayId: string) =>
  [...gatewayKey(gatewayId), 'project-repositories'] as const;

function validateRepositoryPage(page: unknown) {
  // An older/incompatible gateway or proxy can send a successful response
  // with the wrong shape. Optional preloading must never crash the chat.
  if (
    !page ||
    typeof page !== 'object' ||
    !('connected' in page) ||
    typeof page.connected !== 'boolean' ||
    !('incomplete' in page) ||
    typeof page.incomplete !== 'boolean' ||
    !('hasMore' in page) ||
    typeof page.hasMore !== 'boolean' ||
    !('repositories' in page) ||
    !Array.isArray(page.repositories) ||
    !page.repositories.every(
      (repository) =>
        repository &&
        typeof repository.name === 'string' &&
        typeof repository.private === 'boolean',
    )
  ) {
    throw new Error('Invalid repository list returned by the gateway.');
  }
}

export function projectRepositoriesQuery(gatewayId: string, agentId: string) {
  return infiniteQueryOptions({
    // The current gateway MCP catalog grants integrations per authenticated tenant.
    // Keep renderer data scoped to the selected agent as well as its connection.
    queryKey: [...projectRepositoriesKey(gatewayId), agentId] as const,
    queryFn: async ({ signal, pageParam }) => {
      const response = await readJson(
        listProjectRepositories({
          ...gatewayRequest(gatewayId, signal),
          query: { page: pageParam },
        }),
      );
      validateRepositoryPage(response);
      return response;
    },
    initialPageParam: 1,
    getNextPageParam: (last, _pages, page) => (last.hasMore && page < 100 ? page + 1 : undefined),
    retry: (failures, error) =>
      failures === 0 &&
      error instanceof GatewayHttpError &&
      error.status >= 500 &&
      error.status < 600,
    staleTime: 60_000,
  });
}

export function resetProjectRepositories(client: QueryClient, gatewayId: string) {
  // Clearing old data (rather than just marking it stale) prevents disconnected
  // account repositories from surviving a reconnect or a token replacement.
  return client.resetQueries({ queryKey: projectRepositoriesKey(gatewayId) });
}
