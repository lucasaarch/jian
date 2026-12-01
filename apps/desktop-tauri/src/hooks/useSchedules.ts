import type { CreateScheduleRequest, UpdateScheduleRequest } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { createSchedule, deleteSchedule, updateSchedule } from '../platform/schedulesApi';
import { listSchedules } from '../platform/threadsApi';
import { keys, messageOf } from './threadKeys';

export const useSchedules = (gatewayUrl: string, agentId: string) =>
  useQuery({
    queryKey: keys.schedules(gatewayUrl, agentId),
    queryFn: async () => (await listSchedules(gatewayUrl, agentId)).items,
  });

export function useScheduleActions(gatewayUrl: string, agentId: string) {
  const client = useQueryClient();
  const shared = {
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.schedules(gatewayUrl, agentId) }),
  };
  const create = useMutation({
    mutationFn: (made: Partial<CreateScheduleRequest>) => createSchedule(gatewayUrl, agentId, made),
    ...shared,
  });
  const update = useMutation({
    mutationFn: ({ id, ...change }: { id: string } & Partial<UpdateScheduleRequest>) =>
      updateSchedule(gatewayUrl, agentId, id, change),
    ...shared,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteSchedule(gatewayUrl, agentId, id),
    ...shared,
  });
  return { create, update, remove };
}
