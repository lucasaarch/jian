import type { GetLlmUsageData, ListLlmModelsData } from '@jian/protocol';
import { type QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import { llmApi } from '../api/llm';
import { gatewayKey } from './gateway';

export const modelsKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'models'] as const;
export const usageKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'usage'] as const;

export function modelsQuery(gatewayId: string, filter: ListLlmModelsData['query'] | null) {
  return queryOptions({
    queryKey: [...modelsKey(gatewayId), filter] as const,
    queryFn: filter ? ({ signal }) => llmApi.listModels(gatewayId, filter, signal) : skipToken,
    staleTime: 60_000,
  });
}

export function usageQuery(gatewayId: string, filter: GetLlmUsageData['query'] = {}) {
  const query = { days: 30, ...filter };
  return queryOptions({
    queryKey: [...usageKey(gatewayId), query] as const,
    queryFn: ({ signal }) => llmApi.readUsage(gatewayId, query, signal),
  });
}

export function invalidateModels(client: QueryClient, gatewayId: string) {
  return client.invalidateQueries({ queryKey: modelsKey(gatewayId) });
}

export function invalidateUsage(client: QueryClient, gatewayId: string) {
  return client.invalidateQueries({ queryKey: usageKey(gatewayId) });
}
