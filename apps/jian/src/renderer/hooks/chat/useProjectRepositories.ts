import { useInfiniteQuery } from '@tanstack/react-query';
import { projectRepositoriesQuery } from '../../queries/project-repositories';

export function useProjectRepositories(gatewayId: string, agentId: string, available: boolean) {
  // Warm the first page as soon as the active chat context is available,
  // independently of whether the source picker has ever been opened.
  const result = useInfiniteQuery({
    ...projectRepositoriesQuery(gatewayId, agentId),
    enabled: available,
  });
  const pages = result.data?.pages ?? [];
  const connected =
    available &&
    (!result.isError || result.isFetchNextPageError) &&
    pages.length > 0 &&
    pages.every((page) => page.connected);
  const unique = new Map(
    pages.flatMap(({ repositories }) =>
      repositories.map((repo) => [repo.name.toLowerCase(), repo] as const),
    ),
  );
  return {
    items: connected ? [...unique.values()] : [],
    fetchingMore: result.isFetchingNextPage,
    connected,
    incomplete: connected && pages.some(({ incomplete }) => incomplete),
    error: result.isFetchNextPageError,
    hasMore: connected && result.hasNextPage,
    loadMore: () => {
      if (connected && !result.isFetching) void result.fetchNextPage();
    },
    retry: () => {
      if (connected) void result.refetch();
    },
  };
}
