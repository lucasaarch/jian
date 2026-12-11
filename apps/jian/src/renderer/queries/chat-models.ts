import type { ListLlmModelsResponse, StreamConversationData } from '@jian/protocol';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { isEffort } from '../lib/chat/effort';
import type { ProviderAccount } from '../lib/providers/catalog';
import { gatewayKey } from './gateway';
import { modelsQuery } from './llm';
import { providersQuery } from './providers';

export type ConversationModel = Required<
  Pick<StreamConversationData['body'], 'provider' | 'modelId'>
> & {
  key: string;
  accountId: string;
  accountLabel: string;
  label: string;
  reasoningEfforts?: NonNullable<StreamConversationData['body']['reasoningEffort']>[];
} & Pick<ListLlmModelsResponse[number], 'fast' | 'inputModalities' | 'contextWindow'>;

export function conversationModelKey(accountId: string, modelId: string) {
  return JSON.stringify([accountId, modelId]);
}

export function conversationModelsQuery(client: QueryClient, gatewayId: string) {
  return queryOptions({
    queryKey: [...gatewayKey(gatewayId), 'composer-models'] as const,
    queryFn: () => fetchConversationModels(client, gatewayId),
    staleTime: 60_000,
    retry: false,
  });
}

async function fetchConversationModels(client: QueryClient, gatewayId: string) {
  const { persister: _savedAccounts, ...accountsQuery } = providersQuery(gatewayId);
  const accounts = (await client.fetchQuery(accountsQuery)).filter(
    (account): account is ProviderAccount & { provider: ConversationModel['provider'] } =>
      account.active && account.provider !== 'replicate',
  );
  if (!accounts.length) return [];

  const offered = await Promise.allSettled(
    accounts.map(async ({ id, label, provider }) => {
      const { persister: _savedModels, ...query } = modelsQuery(gatewayId, {
        accountId: id,
        provider,
      });
      const catalog = await client.fetchQuery(query);
      return catalog
        .filter(({ outputModalities }) => !outputModalities || outputModalities.includes('text'))
        .map(
          ({
            id: modelId,
            displayName,
            reasoningEfforts,
            fast,
            inputModalities,
            contextWindow,
          }) => ({
            key: conversationModelKey(id, modelId),
            accountLabel: label,
            reasoningEfforts: reasoningEfforts?.filter(isEffort),
            fast,
            inputModalities,
            contextWindow,
            provider,
            accountId: id,
            modelId,
            label: displayName || modelId,
          }),
        );
    }),
  );
  const available = offered.flatMap((result) =>
    result.status === 'fulfilled' ? result.value : [],
  );
  if (!available.length) throw new Error('No text models could be loaded.');
  return available;
}
