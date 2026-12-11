import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { conversationsQuery } from '../../queries/conversations';

const maxConcurrent = 4;

export function useSearchConversations(agents: readonly WorkspaceAgent[]) {
  const client = useQueryClient();
  const targets = agents.map(({ gatewayId, id }) => [gatewayId, id] as const);
  return useQuery({
    queryKey: ['palette', 'conversations', targets],
    staleTime: 0,
    gcTime: 60_000,
    enabled: targets.length > 0,
    queryFn: async ({ signal }) => {
      const remaining = targets.values();
      let failures = 0;
      async function readConversations() {
        const found = [];
        for (const [gatewayId, agentId] of remaining) {
          signal.throwIfAborted();
          try {
            // Share the sidebar's in-flight request, cache key and disk fallback.
            const threads = await client.fetchQuery({
              ...conversationsQuery(gatewayId, agentId),
              staleTime: 15_000,
              gcTime: 30_000,
              retry: false,
            });
            found.push(...threads.map((thread) => ({ gatewayId, agentId, thread })));
          } catch {
            failures++;
          }
        }
        return found;
      }
      const results = await Promise.all(
        Array.from({ length: Math.min(maxConcurrent, targets.length) }, readConversations),
      );
      return {
        failures,
        threads: results
          .flat()
          .sort((a, b) =>
            (b.thread.lastCompletedAt ?? b.thread.createdAt).localeCompare(
              a.thread.lastCompletedAt ?? a.thread.createdAt,
            ),
          ),
      };
    },
  });
}
