import type { ListAgentsResponse } from '@jian/protocol';
import { type UseQueryResult, useQueries } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { agentsQuery } from '../../queries/agents';
import { useGatewaysStore } from '../../stores/gatewaysStore';

type AgentRow = Pick<ListAgentsResponse[number], 'id' | 'name' | 'avatar' | 'description'>;

export interface WorkspaceAgent extends AgentRow {
  gatewayId: string;
  gatewayName: string;
}

function visibleAgents(records: ListAgentsResponse): AgentRow[] {
  return records
    .filter(({ archived }) => !archived)
    .map(({ id, name, avatar, description }) => ({ id, name, avatar, description }));
}

export function useWorkspaceAgents() {
  const gateways = useGatewaysStore((state) => state.gateways);
  const connections = useMemo(() => [...gateways.values()], [gateways]);
  const queries = useMemo(
    () =>
      connections.map(({ connection, status }) => ({
        ...agentsQuery(connection.id),
        enabled: status !== 'unauthorized',
        select: visibleAgents,
      })),
    [connections],
  );
  const combine = useCallback(
    (results: UseQueryResult<AgentRow[]>[]) => ({
      agents: results.flatMap(({ data }, index) => {
        const connection = connections[index]?.connection;
        if (!connection || connections[index]?.status === 'unauthorized') return [];
        return (data ?? []).map((agent) => ({
          ...agent,
          gatewayId: connection.id,
          gatewayName: connection.name,
        }));
      }),
      pending: results.some(({ isLoading }) => isLoading),
      unavailable: results.flatMap((result, index) => {
        const view = connections[index];
        if (!view || (!result.isError && view.status !== 'unauthorized')) return [];
        return [
          {
            id: view.connection.id,
            name: view.connection.name,
            hasAgents: Boolean(result.data?.length) && view.status !== 'unauthorized',
            retry: view.status === 'unauthorized' ? undefined : result.refetch,
          },
        ];
      }),
    }),
    [connections],
  );
  return useQueries({ queries, combine });
}
