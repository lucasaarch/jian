import type {
  CreateAgentRequest,
  CreateChannelAccountRequest,
  CreateProviderRequest,
  PairChannelRequest,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import {
  activateProvider,
  createAgent,
  createChannelAccount,
  listChannelAccounts,
  loadGatewaySetup,
  readCodexDeviceLoginStatus,
  saveProvider,
  startChannelPairing,
  startCodexDeviceLogin,
} from '../platform/gatewayApi';
import { prepareHome, refreshModels } from './useThreads';

export const gatewayQueryKeys = {
  health: (gatewayUrl: string) => ['gateway', gatewayUrl, 'health'] as const,
  setup: (gatewayUrl: string) => ['gateway', gatewayUrl, 'setup'] as const,
  channels: (gatewayUrl: string, agentId: string) =>
    ['gateway', gatewayUrl, 'agents', agentId, 'channels'] as const,
  channelState: (gatewayUrl: string, channelId: string) =>
    ['gateway', gatewayUrl, 'channels', channelId] as const,
  codexDeviceLogin: (gatewayUrl: string, loginId: string) =>
    ['gateway', gatewayUrl, 'codex-device-login', loginId] as const,
};

export function useGatewaySetup(gatewayUrl: string, enabled: boolean) {
  return useQuery({
    queryKey: gatewayQueryKeys.setup(gatewayUrl),
    queryFn: ({ signal }) => loadGatewaySetup(gatewayUrl, signal),
    enabled,
  });
}

export const useChannels = (gatewayUrl: string, agentId: string) =>
  useQuery({
    queryKey: gatewayQueryKeys.channels(gatewayUrl, agentId),
    queryFn: ({ signal }) => listChannelAccounts(gatewayUrl, agentId, signal),
    // A build without channels has no such route, and asking again does not make one.
    retry: false,
  });

export function useCodexDeviceLoginStatus(
  gatewayUrl: string,
  loginId: string | null,
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: gatewayQueryKeys.codexDeviceLogin(gatewayUrl, loginId ?? ''),
    queryFn: ({ signal }) => {
      if (!loginId) throw new Error('A Codex login ID is required to read its status.');
      return readCodexDeviceLoginStatus(gatewayUrl, loginId, signal);
    },
    enabled: enabled && loginId !== null,
    refetchInterval: (current) => (current.state.data?.status === 'pending' ? 2_000 : false),
  });

  useEffect(() => {
    if (query.data?.status === 'connected') {
      void queryClient.invalidateQueries({ queryKey: gatewayQueryKeys.setup(gatewayUrl) });
      void refreshModels(queryClient, gatewayUrl);
    }
  }, [gatewayUrl, query.data?.status, queryClient]);

  return query;
}

export function useGatewayMutations(gatewayUrl: string) {
  const queryClient = useQueryClient();
  const invalidateSetup = () =>
    queryClient.invalidateQueries({ queryKey: gatewayQueryKeys.setup(gatewayUrl) });

  const providersChanged = () => {
    void refreshModels(queryClient, gatewayUrl);
    return invalidateSetup();
  };

  const saveProviderMutation = useMutation({
    mutationFn: (request: CreateProviderRequest) => saveProvider(gatewayUrl, request),
    onSuccess: providersChanged,
  });
  const activateProviderMutation = useMutation({
    mutationFn: (providerId: string) => activateProvider(gatewayUrl, providerId),
    onSuccess: providersChanged,
  });
  const startCodexDeviceLoginMutation = useMutation({
    mutationFn: (request: StartCodexDeviceLogin) => startCodexDeviceLogin(gatewayUrl, request),
  });
  const createAgentMutation = useMutation({
    mutationFn: (request: CreateAgentRequest) => createAgent(gatewayUrl, request),
    onSuccess: (agent) => {
      void prepareHome(queryClient, gatewayUrl, agent.id);
      return invalidateSetup();
    },
  });
  const createChannelMutation = useMutation({
    mutationFn: ({ agentId, request }: { agentId: string; request: CreateChannelAccountRequest }) =>
      createChannelAccount(gatewayUrl, agentId, request),
    onSuccess: (_account, { agentId }) =>
      queryClient.invalidateQueries({ queryKey: gatewayQueryKeys.channels(gatewayUrl, agentId) }),
  });
  const pairChannelMutation = useMutation({
    mutationFn: ({ channelId, request }: { channelId: string; request: PairChannelRequest }) =>
      startChannelPairing(gatewayUrl, channelId, request),
    onSuccess: (state) =>
      queryClient.invalidateQueries({
        queryKey: gatewayQueryKeys.channels(gatewayUrl, state.account.agentId),
      }),
  });

  const createChannel = useCallback(
    (agentId: string, request: CreateChannelAccountRequest) =>
      createChannelMutation.mutateAsync({ agentId, request }),
    [createChannelMutation.mutateAsync],
  );
  const pairChannel = useCallback(
    (channelId: string, request: PairChannelRequest) =>
      pairChannelMutation.mutateAsync({ channelId, request }),
    [pairChannelMutation.mutateAsync],
  );

  return {
    saveProvider: saveProviderMutation.mutateAsync,
    activateProvider: activateProviderMutation.mutateAsync,
    startCodexDeviceLogin: startCodexDeviceLoginMutation.mutateAsync,
    createAgent: createAgentMutation.mutateAsync,
    createChannel,
    pairChannel,
  };
}
