import {
  deleteAgentMemory,
  type GetAgentMemoryResponse,
  getAgentMemory,
  linkAgentMemories,
  listAgentMemories,
  type SaveAgentMemoryData,
  saveAgentMemory,
  unlinkAgentMemories,
} from '@jian/protocol';
import { infiniteQueryOptions, type QueryClient, queryOptions } from '@tanstack/react-query';
import { ensureSuccess, gatewayRequest, readJson } from '../api/client';
import { gatewayKey } from './gateway';

export type AgentMemory = GetAgentMemoryResponse;
export type MemoryKind = 'permanent' | 'flash';
export type MemoryWrite = SaveAgentMemoryData['body'];

export function memoriesKey(gatewayId: string, agentId?: string) {
  const key = [...gatewayKey(gatewayId), 'memories'];
  return agentId === undefined ? key : [...key, agentId];
}

export function memoriesQuery(
  gatewayId: string,
  agentId: string,
  query: string,
  kind?: MemoryKind,
) {
  return infiniteQueryOptions({
    queryKey: [...memoriesKey(gatewayId, agentId), 'list', query, kind],
    queryFn: ({ signal, pageParam }) =>
      readJson(
        listAgentMemories({
          ...gatewayRequest(gatewayId, signal),
          path: { agentId },
          query: { query: query || undefined, kind, offset: pageParam },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    retry: false,
    refetchInterval: 30_000,
  });
}

export function memoryQuery(gatewayId: string, agentId: string, key: string) {
  return queryOptions({
    queryKey: [...memoriesKey(gatewayId, agentId), 'item', key],
    queryFn: ({ signal }) =>
      readJson(
        getAgentMemory({
          ...gatewayRequest(gatewayId, signal),
          path: { agentId, key },
        }),
      ),
    retry: false,
    refetchInterval: 30_000,
  });
}

export function memoryMutations(client: QueryClient, gatewayId: string, agentId: string) {
  const refresh = () => {
    void client.invalidateQueries({ queryKey: memoriesKey(gatewayId, agentId) });
  };
  return {
    save: {
      mutationFn: ({ key, body }: { key: string; body: MemoryWrite }) =>
        readJson(saveAgentMemory({ ...gatewayRequest(gatewayId), path: { agentId, key }, body })),
      onSuccess: (record: AgentMemory) => {
        client.setQueryData(memoryQuery(gatewayId, agentId, record.key).queryKey, record);
        refresh();
      },
    },
    delete: {
      mutationFn: async ({ key, version }: Pick<AgentMemory, 'key' | 'version'>) => {
        ensureSuccess(
          await deleteAgentMemory({
            ...gatewayRequest(gatewayId),
            path: { agentId, key },
            query: { expectedVersion: version },
          }),
        );
      },
      onSuccess: refresh,
    },
    link: {
      mutationFn: ({ key, linkedKey, link }: { key: string; linkedKey: string; link: boolean }) =>
        readJson(
          (link ? linkAgentMemories : unlinkAgentMemories)({
            ...gatewayRequest(gatewayId),
            path: { agentId, key, linkedKey },
          }),
        ),
      onSuccess: (record: AgentMemory) => {
        client.setQueryData(memoryQuery(gatewayId, agentId, record.key).queryKey, record);
        refresh();
      },
    },
  };
}
