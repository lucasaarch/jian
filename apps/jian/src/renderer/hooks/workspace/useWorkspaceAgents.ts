import type { ListAgentsResponse } from '@jian/protocol';
import { type UseQueryResult, useQueries } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import { agentsQuery } from '../../queries/agents';
import { type GatewaySyncState, useGatewaysStore } from '../../stores/gatewaysStore';

type AgentRow = Pick<ListAgentsResponse[number], 'id' | 'name' | 'avatar' | 'description'>;

export interface WorkspaceAgent extends AgentRow {
  gatewayId: string;
  gatewayName: string;
}

export interface WorkspaceGateway {
  connection: GatewayConnection;
  status: GatewaySyncState;
  agents: WorkspaceAgent[];
  pending: boolean;
  canCreate: boolean;
  retry?: () => unknown;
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
    (results: UseQueryResult<AgentRow[]>[]): WorkspaceGateway[] =>
      connections.map(({ connection, status }, index) => {
        const result = results[index];
        const records = status === 'unauthorized' ? [] : (result?.data ?? []);
        const agents = records.map((agent) => ({
          ...agent,
          gatewayId: connection.id,
          gatewayName: connection.name,
        }));
        return {
          connection,
          status,
          agents,
          pending: result?.isLoading ?? false,
          canCreate: status === 'connected' || status === 'unsupported',
          retry: status !== 'unauthorized' && result?.isError ? result.refetch : undefined,
        };
      }),
    [connections],
  );
  return useQueries({ queries, combine });
}
