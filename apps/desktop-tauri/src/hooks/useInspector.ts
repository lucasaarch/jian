import type { ObjectiveView } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { listChannelAccounts } from '../platform/gatewayApi';
import {
  dropObjective,
  listSchedules,
  readContext,
  readObjective,
  setObjective,
} from '../platform/threadsApi';
import { keys, messageOf } from './threadKeys';

/** How full a conversation is and what it took. Read again as the agent goes on. */
export const useContextFill = (gatewayUrl: string, threadId: string, agentId: string) =>
  useQuery({
    queryKey: keys.context(gatewayUrl, threadId, agentId),
    queryFn: () => readContext(gatewayUrl, threadId, agentId),
  });

/** What the agent is after in a conversation, and the person's say in it. */
export function useObjective(gatewayUrl: string, threadId: string, agentId: string) {
  const client = useQueryClient();
  const queryKey = keys.objective(gatewayUrl, threadId, agentId);
  const { data } = useQuery({
    queryKey,
    queryFn: () => readObjective(gatewayUrl, threadId, agentId),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const onSuccess = (objective: ObjectiveView) => client.setQueryData(queryKey, objective);
  const onError = (error: unknown) => {
    toast.error(messageOf(error));
  };
  const set = useMutation({
    mutationFn: (text: string) => setObjective(gatewayUrl, threadId, agentId, text),
    onSuccess,
    onError,
  });
  const drop = useMutation({
    mutationFn: () => dropObjective(gatewayUrl, threadId, agentId),
    onSuccess,
    onError,
  });

  return { objective: data, set: set.mutateAsync, drop: () => drop.mutate() };
}

export const useSchedules = (gatewayUrl: string, agentId: string) =>
  useQuery({
    queryKey: ['gateway', gatewayUrl, 'agents', agentId, 'schedules'],
    queryFn: async () => (await listSchedules(gatewayUrl, agentId)).items,
  });

export const useChannels = (gatewayUrl: string, agentId: string) =>
  useQuery({
    queryKey: ['gateway', gatewayUrl, 'agents', agentId, 'channels'],
    queryFn: ({ signal }) => listChannelAccounts(gatewayUrl, agentId, signal),
    // A build without channels has no such route, and asking again does not make one.
    retry: false,
  });
