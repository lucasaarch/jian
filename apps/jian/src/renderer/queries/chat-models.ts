import type { ListLlmModelsResponse, StreamConversationData } from '@jian/protocol';
import { type UseQueryResult, useQueries, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { isEffort } from '../lib/chat/effort';
import type { ProviderAccount } from '../lib/providers/catalog';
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

const noTextModels = new Error('No text models could be loaded.');

export function useConversationModels(gatewayId: string) {
  const accountsQuery = useQuery(providersQuery(gatewayId));
  const accounts = useMemo(
    () =>
      (accountsQuery.data ?? []).filter(
        (account): account is ProviderAccount & { provider: ConversationModel['provider'] } =>
          account.active && account.provider !== 'replicate',
      ),
    [accountsQuery.data],
  );
  const combine = useCallback(
    (catalogs: UseQueryResult<ListLlmModelsResponse>[]) => ({
      data: accounts.flatMap(({ id, label, provider }, index): ConversationModel[] =>
        (catalogs[index]?.data ?? [])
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
          ),
      ),
      isPending: catalogs.some(({ isPending }) => isPending),
      error: catalogs.find(({ error }) => error)?.error,
      refetch: catalogs.map(({ refetch }) => refetch),
    }),
    [accounts],
  );
  // Each account's cached catalog can reach the picker while other providers are still loading.
  const catalogs = useQueries({
    queries: accounts.map(({ id, provider }) =>
      modelsQuery(gatewayId, { accountId: id, provider }),
    ),
    combine,
  });
  const isLoadingCatalogs = accountsQuery.isPending || catalogs.isPending;
  const error =
    !isLoadingCatalogs && !catalogs.data.length
      ? (catalogs.error ?? (accounts.length ? noTextModels : accountsQuery.error))
      : null;
  return {
    data: catalogs.data,
    isPending: isLoadingCatalogs && !catalogs.data.length,
    isLoadingCatalogs,
    error,
    refetch: () =>
      Promise.all(
        catalogs.refetch.length
          ? catalogs.refetch.map((refetch) => refetch())
          : [accountsQuery.refetch()],
      ),
  };
}
