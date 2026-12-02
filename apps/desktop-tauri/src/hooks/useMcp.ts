import type { CreateMcpServerRequest, UpdateConnectorAccountRequest } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LOGIN_REDIRECT } from '../lib/mcp';
import {
  createMcpServer,
  deleteMcpServer,
  finishMcpLogin,
  listMcpServers,
  startMcpLogin,
  updateMcpServer,
} from '../platform/mcpApi';
import { keys, messageOf } from './threadKeys';

/** The MCP servers the person sees: the workspace's, and those of agents they see. */
export const useMcpServers = (gatewayUrl: string) =>
  useQuery({ queryKey: keys.mcp(gatewayUrl), queryFn: () => listMcpServers(gatewayUrl) });

export function useMcpActions(gatewayUrl: string) {
  const client = useQueryClient();
  const shared = {
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    // Without an answer it may have been done all the same. What replaces what is read again too.
    onSettled: () => client.invalidateQueries({ queryKey: keys.mcp(gatewayUrl) }),
  };
  const add = useMutation({
    mutationFn: (made: CreateMcpServerRequest) => createMcpServer(gatewayUrl, made),
    ...shared,
  });
  const change = useMutation({
    mutationFn: ({ id, ...what }: { id: string } & UpdateConnectorAccountRequest) =>
      updateMcpServer(gatewayUrl, id, what),
    ...shared,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteMcpServer(gatewayUrl, id),
    ...shared,
  });
  const startLogin = useMutation({
    mutationFn: (id: string) => startMcpLogin(gatewayUrl, id, LOGIN_REDIRECT),
    ...shared,
  });
  const finishLogin = useMutation({
    mutationFn: ({ id, ...answer }: { id: string; code: string; state: string }) =>
      finishMcpLogin(gatewayUrl, id, answer),
    ...shared,
  });
  return { add, change, remove, startLogin, finishLogin };
}
