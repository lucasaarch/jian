import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  issueMachine,
  listDevices,
  listMachines,
  revokeDevice,
  revokeMachine,
  rotateMachine,
} from '../platform/machinesApi';
import { keys, messageOf } from './threadKeys';

/** The machines of the workspace. Kept up to date by `useLiveThreads`. */
export const useMachines = (gatewayUrl: string) =>
  useQuery({
    queryKey: keys.machines(gatewayUrl),
    queryFn: () => listMachines(gatewayUrl),
  });

export function useMachineActions(gatewayUrl: string) {
  const client = useQueryClient();
  const shared = {
    // A token is not kept once it was shown.
    gcTime: 0,
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    // Without an answer it may have been done all the same.
    onSettled: () => client.invalidateQueries({ queryKey: keys.machines(gatewayUrl) }),
  };
  const issue = useMutation({
    mutationFn: (name: string) => issueMachine(gatewayUrl, name),
    ...shared,
  });
  const rotate = useMutation({
    mutationFn: (id: string) => rotateMachine(gatewayUrl, id),
    ...shared,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeMachine(gatewayUrl, id),
    ...shared,
  });
  return { issue, rotate, revoke };
}

/** The phones of the workspace. The gateway sends no event for them: a change refetches. */
export const useDevices = (gatewayUrl: string) =>
  useQuery({
    queryKey: keys.devices(gatewayUrl),
    queryFn: () => listDevices(gatewayUrl),
  });

export function useRemoveDevice(gatewayUrl: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => revokeDevice(gatewayUrl, id),
    onError: (error: unknown) => {
      toast.error(messageOf(error));
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.devices(gatewayUrl) }),
  });
}
