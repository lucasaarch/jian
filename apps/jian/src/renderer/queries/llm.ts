import type { GetLlmUsageData, ListLlmModelsData } from '@jian/protocol';
import { type QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import { llmApi } from '../api/llm';

const modelsKey = ['llm', 'models'] as const;
const usageKey = ['llm', 'usage'] as const;

export function modelsQuery(filter: ListLlmModelsData['query'] | null) {
  return queryOptions({
    queryKey: [...modelsKey, filter] as const,
    queryFn: filter ? ({ signal }) => llmApi.listModels(filter, signal) : skipToken,
    staleTime: 60_000,
  });
}

export function usageQuery(filter: GetLlmUsageData['query'] = {}) {
  const query = { days: 30, ...filter };
  return queryOptions({
    queryKey: [...usageKey, query] as const,
    queryFn: ({ signal }) => llmApi.readUsage(query, signal),
  });
}

export function invalidateModels(client: QueryClient) {
  return client.invalidateQueries({ queryKey: modelsKey });
}

export function invalidateUsage(client: QueryClient) {
  return client.invalidateQueries({ queryKey: usageKey });
}
