import type {
  ConnectProviderData,
  ReconnectProviderData,
  UpdateProviderData,
} from '@jian/protocol';
import { mutationOptions, type QueryClient, queryOptions } from '@tanstack/react-query';
import { providersApi } from '../api/providers';
import { invalidateModels } from './llm';

const providersKey = ['providers', 'accounts'] as const;

export function providersQuery() {
  return queryOptions({
    queryKey: providersKey,
    queryFn: ({ signal }) => providersApi.list(signal),
  });
}

export function refreshProviderAccounts(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: providersKey }),
    invalidateModels(client),
  ]);
}

// Credentials go straight to the HTTP client so mutation variables cannot retain them.
export async function connectProvider(client: QueryClient, input: ConnectProviderData['body']) {
  const account = await providersApi.connect(input);
  await refreshProviderAccounts(client);
  return account;
}

export async function reconnectProvider(
  client: QueryClient,
  id: string,
  input: ReconnectProviderData['body'],
) {
  const account = await providersApi.reconnect(id, input);
  await refreshProviderAccounts(client);
  return account;
}

export function updateProviderMutation() {
  return mutationOptions({
    mutationFn: ({ id, changes }: { id: string; changes: UpdateProviderData['body'] }) =>
      providersApi.update(id, changes),
    onSuccess: (_account, _input, _onMutate, { client }) =>
      client.invalidateQueries({ queryKey: providersKey }),
  });
}

export function activateProviderMutation() {
  return mutationOptions({
    mutationFn: providersApi.activate,
    onSuccess: (_account, _id, _onMutate, { client }) => refreshProviderAccounts(client),
  });
}

export function revokeProviderMutation() {
  return mutationOptions({
    mutationFn: providersApi.revoke,
    onSuccess: (_result, _id, _onMutate, { client }) => refreshProviderAccounts(client),
  });
}
