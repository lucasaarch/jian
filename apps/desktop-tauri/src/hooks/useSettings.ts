import type { ProactivityModeView, UpdateAgentRequest } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  archiveAgent,
  readProactivity,
  readProviderUsage,
  renameProvider,
  revokeProvider,
  saveProactivity,
  updateAgent,
} from '../platform/gatewayApi';
import { messageOf } from './threadKeys';
import { gatewayQueryKeys } from './useGatewayApi';
import { refreshModels } from './useThreads';

const onError = (error: unknown) => {
  toast.error(messageOf(error));
};

const agentKey = (url: string, id: string, what: string) =>
  ['gateway', url, 'agents', id, what] as const;

/** Changing an agent, and putting it away. */
export function useAgentSettings(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const changed = () => client.invalidateQueries({ queryKey: gatewayQueryKeys.setup(gatewayUrl) });
  const update = useMutation({
    mutationFn: (changes: Partial<UpdateAgentRequest>) => updateAgent(gatewayUrl, agentId, changes),
    onSuccess: changed,
    onError,
  });
  const archive = useMutation({
    mutationFn: () => archiveAgent(gatewayUrl, agentId),
    onSuccess: changed,
    onError,
  });
  return { update, archive };
}

/** What it may do by itself. While that is being kept, it is what was asked for. */
export function useProactivity(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const queryKey = agentKey(gatewayUrl, agentId, 'proactivity');
  const { data } = useQuery({ queryKey, queryFn: () => readProactivity(gatewayUrl, agentId) });
  const save = useMutation({
    // One after another: two that crossed would leave the first as the last.
    scope: { id: queryKey.join(' ') },
    mutationFn: (mode: ProactivityModeView) => saveProactivity(gatewayUrl, agentId, { mode }),
    onSuccess: (saved) => client.setQueryData(queryKey, saved),
    onError,
  });
  return { mode: save.isPending ? save.variables : data?.mode, save: save.mutate };
}

export function useRevokeProvider(gatewayUrl: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (providerId: string) => revokeProvider(gatewayUrl, providerId),
    onSuccess: () => {
      void refreshModels(client, gatewayUrl);
      return client.invalidateQueries({ queryKey: gatewayQueryKeys.setup(gatewayUrl) });
    },
    onError,
  });
}

export function useRenameProvider(gatewayUrl: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, label }: { id: string; label: string }) =>
      renameProvider(gatewayUrl, id, label),
    onSuccess: () => client.invalidateQueries({ queryKey: gatewayQueryKeys.setup(gatewayUrl) }),
    onError,
  });
}

export const useProviderUsage = (gatewayUrl: string, providerId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['gateway', gatewayUrl, 'providers', providerId, 'usage'],
    queryFn: () => readProviderUsage(gatewayUrl, providerId),
    enabled,
    staleTime: 30_000,
  }).data;
