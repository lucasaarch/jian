import type { StreamConversationData } from '@jian/protocol';
import type { QueryClient } from '@tanstack/react-query';
import { modelsQuery } from './llm';
import { providersQuery } from './providers';

export type ConversationModel = Pick<StreamConversationData['body'], 'provider' | 'modelId'> & {
  accountId: string;
  label: string;
};

export async function fetchConversationModels(client: QueryClient, gatewayId: string) {
  const { persister: _savedAccounts, ...accountsQuery } = providersQuery(gatewayId);
  const accounts = (await client.fetchQuery(accountsQuery)).filter((account) => account.active);
  if (!accounts.length) throw new Error('Connect a model provider to send messages.');

  const offered = await Promise.allSettled(
    accounts.map(async ({ id, label, provider }) => {
      const { persister: _savedModels, ...query } = modelsQuery(gatewayId, {
        accountId: id,
        provider,
      });
      const catalog = await client.fetchQuery(query);
      return catalog
        .filter(({ outputModalities }) => !outputModalities || outputModalities.includes('text'))
        .map(({ id: modelId, displayName }) => ({
          provider,
          accountId: id,
          modelId,
          label: `${displayName || modelId} · ${label}`,
        }));
    }),
  );
  const available = offered.flatMap((result) =>
    result.status === 'fulfilled' ? result.value : [],
  );
  if (!available.length) throw new Error('No text models could be loaded.');
  return available;
}
