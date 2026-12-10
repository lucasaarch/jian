import type {
  ConnectProviderData,
  ReconnectProviderData,
  UpdateProviderData,
} from '@jian/protocol';
import { mutationOptions, type QueryClient, queryOptions } from '@tanstack/react-query';
import { providersApi } from '../api/providers';
import { diskBackedQuery } from './disk-cache';
import { gatewayKey } from './gateway';
import { invalidateModels } from './llm';

export const providersKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'providers'] as const;

export function providersQuery(gatewayId: string) {
  return queryOptions({
    queryKey: [...providersKey(gatewayId), 'accounts'] as const,
    ...diskBackedQuery((signal, mode) => providersApi.list(gatewayId, signal, mode)),
  });
}

export function refreshProviderAccounts(client: QueryClient, gatewayId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: providersKey(gatewayId) }),
    invalidateModels(client, gatewayId),
  ]);
}

// Credentials go straight to the HTTP client so mutation variables cannot retain them.
export async function connectProvider(
  client: QueryClient,
  gatewayId: string,
  input: ConnectProviderData['body'],
) {
  const account = await providersApi.connect(gatewayId, input);
  await refreshProviderAccounts(client, gatewayId);
  return account;
}

export async function reconnectProvider(
  client: QueryClient,
  gatewayId: string,
  id: string,
  input: ReconnectProviderData['body'],
) {
  const account = await providersApi.reconnect(gatewayId, id, input);
  await refreshProviderAccounts(client, gatewayId);
  return account;
}

export function updateProviderMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: ({ id, changes }: { id: string; changes: UpdateProviderData['body'] }) =>
      providersApi.update(gatewayId, id, changes),
    onSuccess: (_account, _input, _onMutate, { client }) =>
      client.invalidateQueries({ queryKey: providersKey(gatewayId) }),
  });
}

export function activateProviderMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: (id: string) => providersApi.activate(gatewayId, id),
    onSuccess: (_account, _id, _onMutate, { client }) => refreshProviderAccounts(client, gatewayId),
  });
}

export function revokeProviderMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: (id: string) => providersApi.revoke(gatewayId, id),
    onSuccess: (_result, _id, _onMutate, { client }) => refreshProviderAccounts(client, gatewayId),
  });
}
