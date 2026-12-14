import { listProjectRepositories } from '@jian/protocol';
import { useInfiniteQuery } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../../api/client';
import { gatewayKey } from '../../queries/gateway';

export function useProjectRepositories(gatewayId: string, open: boolean) {
  const result = useInfiniteQuery({
    queryKey: [...gatewayKey(gatewayId), 'project-repositories'],
    queryFn: ({ signal, pageParam }) =>
      readJson(
        listProjectRepositories({
          ...gatewayRequest(gatewayId, signal),
          query: { page: pageParam },
        }),
      ),
    initialPageParam: 1,
    getNextPageParam: (last, _pages, page) => (last.hasMore && page < 100 ? page + 1 : undefined),
    enabled: open,
    retry: false,
    staleTime: 0,
  });
  const pages = result.data?.pages ?? [];
  const unique = new Map(
    pages.flatMap(({ repositories }) =>
      repositories.map((repo) => [repo.name.toLowerCase(), repo] as const),
    ),
  );
  return {
    items:
      result.isError || (result.isFetching && !result.isFetchingNextPage)
        ? []
        : [...unique.values()],
    pending: result.isPending || (result.isFetching && !result.isFetchingNextPage),
    fetchingMore: result.isFetchingNextPage,
    connected: pages[0]?.connected,
    incomplete: pages.some(({ incomplete }) => incomplete),
    error: result.isError,
    hasMore: result.hasNextPage,
    loadMore: () => void result.fetchNextPage(),
    retry: () => void result.refetch(),
  };
}
