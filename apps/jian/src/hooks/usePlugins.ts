import type { ConnectorAccountView } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  connectPlugin,
  connectStatus,
  disconnectPlugin,
  listAgentPlugins,
  listPluginAccounts,
  listPlugins,
  listPluginTools,
  renamePluginAccount,
  setAgentPlugin,
  setPluginTools,
  startPluginConnect,
} from '../platform/pluginsApi';
import { keys, messageOf } from './threadKeys';

const key = keys.plugins;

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

/** Only what turns the plugin on for every agent counts: not an account made for some agents. */
export const sharedAccount = (accounts: ConnectorAccountView[] | undefined, id: string) =>
  accounts?.find((one) => one.plugin === id && one.scope.type === 'shared');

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
  // A plugin with nothing to fill in signs in on its service's page; `useConnectWait` follows it.
  const start = useMutation({
    mutationFn: (plugin: { id: string; name: string }) =>
      startPluginConnect(gatewayUrl, plugin, {}),
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => disconnectPlugin(gatewayUrl, id),
    onError: (error) => {
      toast.error(messageOf(error));
    },
    ...shared,
  });
  const renameAccount = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      renamePluginAccount(gatewayUrl, id, name),
    onError: (error) => {
      toast.error(messageOf(error));
    },
    ...shared,
  });
  return { connect, start, disconnect, renameAccount };
}

/** How often a connect the person finishes in the browser is asked about, in milliseconds. */
const WAIT_EVERY = 1500;

/**
 * Follows a connect the person finishes in the browser, where the gateway's own page ends it:
 * asked again until it is no longer pending. Once connected, what lists plugins and MCP servers
 * is read again and `onConnected` is told; a failure, or an attempt past its ten minutes, is
 * `failure`, in words for the person.
 */
export function useConnectWait(
  gatewayUrl: string,
  wait: { plugin: string; accountRef: string } | null,
  onConnected: (account: ConnectorAccountView) => void,
) {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: [...key(gatewayUrl), 'connect', wait?.plugin, wait?.accountRef],
    // Told from here, not from an effect: the answer that says connected is read once.
    queryFn: async () => {
      const now = await connectStatus(gatewayUrl, wait?.plugin ?? '', wait?.accountRef ?? '');
      if (now.state === 'connected') {
        // Not this query itself: asked again, it would say connected a second time.
        await Promise.all([
          client.invalidateQueries({
            queryKey: key(gatewayUrl),
            predicate: ({ queryKey }) => queryKey[3] !== 'connect',
          }),
          client.invalidateQueries({ queryKey: keys.mcp(gatewayUrl) }),
        ]);
        onConnected(now.account);
      }
      return now;
    },
    enabled: wait !== null,
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => (state.data?.state === 'pending' ? WAIT_EVERY : false),
  });
  const failure = status.error
    ? 'This sign-in expired or could not be followed. Start it again.'
    : status.data?.state === 'failed'
      ? status.data.message
      : null;
  return { failure };
}

/** The accounts one agent reaches, and what it chose about each: on or off, and which tools. */
export function useAgentPlugins(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const queryKey = [...key(gatewayUrl), 'agent', agentId];
  const list = useQuery({
    queryKey,
    queryFn: async () => (await listAgentPlugins(gatewayUrl, agentId)).items,
  });
  const shared = {
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    // Exact: the tools an account offers are not asked again for what was chosen.
    onSettled: () => client.invalidateQueries({ queryKey, exact: true }),
  };
  const set = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      setAgentPlugin(gatewayUrl, agentId, id, enabled),
    ...shared,
  });
  const saveTools = useMutation({
    mutationFn: ({ id, tools }: { id: string; tools: string[] | null }) =>
      setPluginTools(gatewayUrl, agentId, id, tools),
    ...shared,
  });
  return { ...list, set, saveTools };
}

/** What an account offers, asked each time: it may have changed, or be away. */
export const usePluginTools = (gatewayUrl: string, agentId: string, id: string | null) =>
  useQuery({
    queryKey: [...key(gatewayUrl), 'agent', agentId, 'tools', id],
    queryFn: async () => (await listPluginTools(gatewayUrl, agentId, id ?? '')).items,
    enabled: id !== null,
    retry: false,
    gcTime: 0,
  });
