import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  connectPlugin,
  disconnectPlugin,
  listPluginAccounts,
  listPlugins,
} from '../platform/pluginsApi';
import { messageOf } from './threadKeys';

const key = (url: string) => ['gateway', url, 'plugins'] as const;

/** What is connected for the plugins: one query, whoever watches it. */
export const pluginAccountsQuery = (gatewayUrl: string) => ({
  queryKey: [...key(gatewayUrl), 'accounts'],
  queryFn: () => listPluginAccounts(gatewayUrl),
});

/** The plugins on offer, and which of them are connected. */
export function usePlugins(gatewayUrl: string) {
  const plugins = useQuery({
    queryKey: [...key(gatewayUrl), 'catalog'],
    queryFn: () => listPlugins(gatewayUrl),
  });
  const accounts = useQuery(pluginAccountsQuery(gatewayUrl));
  return { plugins, accounts };
}

export function usePluginActions(gatewayUrl: string) {
  const client = useQueryClient();
  const shared = {
    // Without an answer it may have been done all the same.
    onSettled: () => client.invalidateQueries({ queryKey: key(gatewayUrl) }),
  };
  const connect = useMutation({
    mutationFn: ({
      plugin,
      settings,
    }: {
      plugin: { id: string; name: string };
      settings: Record<string, string>;
    }) => connectPlugin(gatewayUrl, plugin, settings),
    ...shared,
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => disconnectPlugin(gatewayUrl, id),
    onError: (error) => {
      toast.error(messageOf(error));
    },
    ...shared,
  });
  return { connect, disconnect };
}
