import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CreateMcpServerRequest, UpdateMcpServerRequest } from '../lib/mcpServer';
import {
  createMcpServer,
  deleteMcpServer,
  listMcpServers,
  startMcpLogin,
  updateMcpServer,
} from '../platform/mcpApi';
import { keys, messageOf } from './threadKeys';

/**
 * The MCP servers the person sees: the workspace's, and those of agents they see. A server the
 * gateway has not read yet says `checking`, and is asked again until it does not.
 */
export const useMcpServers = (gatewayUrl: string, enabled = true) =>
  useQuery({
    queryKey: [...keys.mcp(gatewayUrl), 'servers'],
    queryFn: () => listMcpServers(gatewayUrl),
    enabled,
    refetchInterval: ({ state }) =>
      state.data?.some(({ status }) => status === 'checking') ? 2000 : false,
  });

export function useMcpActions(gatewayUrl: string) {
  const client = useQueryClient();
  const shared = {
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    // Without an answer it may have been done all the same. What replaces what is read again too,
    // and the agents' lists of plugins, which hold the servers.
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.mcp(gatewayUrl) }),
        client.invalidateQueries({ queryKey: keys.plugins(gatewayUrl) }),
      ]),
  };
  // The dialog that asks for these says why they failed, where the person is typing.
  const inDialog = { onSettled: shared.onSettled };
  const add = useMutation({
    mutationFn: (made: CreateMcpServerRequest) => createMcpServer(gatewayUrl, made),
    ...inDialog,
  });
  const change = useMutation({
    mutationFn: ({ id, ...what }: { id: string } & UpdateMcpServerRequest) =>
      updateMcpServer(gatewayUrl, id, what),
    ...inDialog,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteMcpServer(gatewayUrl, id),
    ...shared,
  });
  // The sign-in itself ends in the browser; `useConnectWait` follows it.
  const startLogin = useMutation({
    mutationFn: (start: Parameters<typeof startMcpLogin>[1]) => startMcpLogin(gatewayUrl, start),
    ...shared,
  });
  return { add, change, remove, startLogin };
}
