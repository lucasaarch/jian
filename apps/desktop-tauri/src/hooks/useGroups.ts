import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Activity } from '../lib/activity';
import { withThread } from '../lib/activity';
import { GatewayError } from '../platform/gatewayApi';
import {
  addToGroup,
  createGroup,
  deleteGroup,
  readThreadSummary,
  removeFromGroup,
  renameGroup,
} from '../platform/threadsApi';
import { keys, messageOf } from './threadKeys';

/** Making, changing and putting away the owner's groups. The sidebar follows the activity. */
export function useGroups(gatewayUrl: string) {
  const client = useQueryClient();
  const key = keys.activity(gatewayUrl);
  const fail = (error: unknown) => toast.error(messageOf(error));
  const put = (thread: Parameters<typeof withThread>[1]) =>
    client.setQueryData<Activity>(
      key,
      (held) => held && { ...held, threads: withThread(held.threads, thread) },
    );

  const create = useMutation({
    mutationFn: ({ title, agentIds }: { title: string; agentIds: string[] }) =>
      createGroup(gatewayUrl, title, agentIds),
    onSuccess: put,
    onError: fail,
  });
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      renameGroup(gatewayUrl, id, title),
    onSuccess: put,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteGroup(gatewayUrl, id),
    onSuccess: (_, id) =>
      client.setQueryData<Activity>(
        key,
        (held) => held && { ...held, threads: held.threads.filter((thread) => thread.id !== id) },
      ),
    onError: fail,
  });
  const setMembers = useMutation({
    // Against the group as it is now, not as the dialog found it: someone may have joined or left
    // since, and an agent put away is a member too. Already there or already gone is done.
    mutationFn: async ({ id, agentIds }: { id: string; agentIds: string[] }) => {
      const live = await readThreadSummary(gatewayUrl, id);
      const now = live.participants.flatMap((who) => (who.kind === 'agent' ? [who.id] : []));
      for (const agentId of agentIds.filter((one) => !now.includes(one)))
        await addToGroup(gatewayUrl, id, agentId);
      for (const agentId of now.filter((one) => !agentIds.includes(one)))
        await removeFromGroup(gatewayUrl, id, agentId).catch((error: unknown) => {
          if (!(error instanceof GatewayError && error.status === 404)) throw error;
        });
    },
    // The gateway tells of the thread as it is now; it is read again to be sure.
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
    onError: fail,
  });
  return { create, rename, remove, setMembers };
}
