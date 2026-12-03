import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { GatewayError } from '../platform/gatewayApi';
import { deleteMemory, listMemories, writeMemory } from '../platform/memoriesApi';
import { keys, messageOf } from './threadKeys';

/** What an agent keeps in memory: all of it, or what a search finds. */
export const useMemories = (gatewayUrl: string, agentId: string, query: string) =>
  useInfiniteQuery({
    queryKey: [...keys.memories(gatewayUrl, agentId), query],
    queryFn: ({ pageParam }) => listMemories(gatewayUrl, agentId, { query, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    placeholderData: keepPreviousData,
  });

export function useMemoryActions(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const onSettled = () =>
    client.invalidateQueries({ queryKey: keys.memories(gatewayUrl, agentId) });
  const write = useMutation({
    mutationFn: ({ key, ...change }: { key: string; content: string; expectedVersion: number }) =>
      writeMemory(gatewayUrl, agentId, key, change),
    onError: (error: unknown, { expectedVersion }) => {
      const clash = error instanceof GatewayError && error.status === 409;
      toast.error(
        !clash
          ? messageOf(error)
          : expectedVersion === 0
            ? 'There is a memory with that name already.'
            : 'It was changed meanwhile. Close this and open it again.',
      );
    },
    onSettled,
  });
  const remove = useMutation({
    mutationFn: ({ key, version }: { key: string; version: number }) =>
      deleteMemory(gatewayUrl, agentId, key, version),
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    onSettled,
  });
  return { write, remove };
}
