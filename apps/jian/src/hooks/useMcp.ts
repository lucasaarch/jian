import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LOGIN_REDIRECT } from '../lib/mcp';
import type { CreateMcpServerRequest, UpdateMcpServerRequest } from '../lib/mcpServer';
import {
  createMcpServer,
  deleteMcpServer,
  finishMcpLogin,
  listAgentMcp,
  listMcpServers,
  listMcpTools,
  setAgentMcp,
  setMcpTools,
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

/** The servers one agent reaches, and what it chose about each: on or off, and which tools. */
export function useAgentMcp(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const queryKey = [...keys.mcp(gatewayUrl), 'agent', agentId];
  const list = useQuery({
    queryKey,
    queryFn: async () => (await listAgentMcp(gatewayUrl, agentId)).items,
  });
  const shared = {
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    // Exact: the tools the server offers are not asked again for what was chosen.
    onSettled: () => client.invalidateQueries({ queryKey, exact: true }),
  };
  const set = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      setAgentMcp(gatewayUrl, agentId, id, enabled),
    ...shared,
  });
  const saveTools = useMutation({
    mutationFn: ({ id, tools }: { id: string; tools: string[] | null }) =>
      setMcpTools(gatewayUrl, agentId, id, tools),
    ...shared,
  });
  return { ...list, set, saveTools };
}

/** What a server offers, asked each time: it may have changed, or be away. */
export const useMcpTools = (gatewayUrl: string, agentId: string, id: string | null) =>
  useQuery({
    queryKey: [...keys.mcp(gatewayUrl), 'agent', agentId, 'tools', id],
    queryFn: async () => (await listMcpTools(gatewayUrl, agentId, id ?? '')).items,
    enabled: id !== null,
    retry: false,
    gcTime: 0,
  });

export function useMcpActions(gatewayUrl: string) {
  const client = useQueryClient();
  const shared = {
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    // Without an answer it may have been done all the same. What replaces what is read again too.
    onSettled: () => client.invalidateQueries({ queryKey: keys.mcp(gatewayUrl) }),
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
  const startLogin = useMutation({
    mutationFn: (start: Parameters<typeof startMcpLogin>[1]) =>
      startMcpLogin(gatewayUrl, start, LOGIN_REDIRECT),
    ...shared,
  });
  const finishLogin = useMutation({
    mutationFn: ({ accountRef, ...answer }: { accountRef: string; code: string; state: string }) =>
      finishMcpLogin(gatewayUrl, accountRef, answer),
    ...shared,
  });
  return { add, change, remove, startLogin, finishLogin };
}
