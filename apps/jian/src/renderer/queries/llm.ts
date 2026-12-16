import {
  type GetLlmUsageData,
  type ListImageModelsData,
  type ListLlmModelsData,
  listImageModels,
} from '@jian/protocol';
import { type QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';
import { llmApi } from '../api/llm';
import { diskBackedQuery } from './disk-cache';
import { gatewayKey } from './gateway';

export const modelsKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'models'] as const;
const imageModelsKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'image-models'] as const;
export const usageKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'usage'] as const;

export function modelsQuery(gatewayId: string, filter: ListLlmModelsData['query'] | null) {
  return queryOptions({
    queryKey: [...modelsKey(gatewayId), filter] as const,
    // Model limits can change when the Gateway refreshes a provider catalog. Keep
    // the picker from treating a previous context window as permanently current.
    staleTime: 60_000,
    ...(filter
      ? {
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            llmApi.listModels(gatewayId, filter, signal),
        }
      : { queryFn: skipToken }),
  });
}

export function usageQuery(gatewayId: string, filter: GetLlmUsageData['query'] = {}) {
  const query = { days: 30, ...filter };
  return queryOptions({
    queryKey: [...usageKey(gatewayId), query] as const,
    ...diskBackedQuery((signal, mode) => llmApi.readUsage(gatewayId, query, signal, mode)),
  });
}

export function imageModelsQuery(gatewayId: string, query: ListImageModelsData['query']) {
  return queryOptions({
    queryKey: [...imageModelsKey(gatewayId), query],
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    queryFn: ({ signal }) =>
      readJson(
        listImageModels({
          ...gatewayRequest(gatewayId, signal),
          query,
        }),
      ),
  });
}

export function invalidateModels(client: QueryClient, gatewayId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: modelsKey(gatewayId) }),
    client.invalidateQueries({ queryKey: imageModelsKey(gatewayId) }),
  ]);
}

export function invalidateUsage(client: QueryClient, gatewayId: string) {
  return client.invalidateQueries({ queryKey: usageKey(gatewayId) });
}
