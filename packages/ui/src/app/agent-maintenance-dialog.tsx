'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '../kit';
import type { Profile } from '../lib/api';
import { panelApi } from '../lib/query/client';
import { queries, useProfiles } from '../lib/query/profile';
import { useAgentOverlay } from '../lib/stores/agent-overlay';
import { useLastProfile } from '../lib/stores/last-profile';
import { useOnboarding } from '../lib/stores/onboarding';
import { useRefresh } from '../lib/workspace';
import { useRouter } from '../platform/navigation';

export function AgentMaintenanceDialog() {
  const request = useAgentOverlay((state) => state.maintenance);
  const dismiss = useAgentOverlay((state) => state.closeMaintenance);
  const found = useProfiles().data?.find((item) => item.id === request?.profileId);
  const [last, setLast] = useState<Profile>();
  if (found && last !== found) setLast(found);
  const profile = found ?? last;
  const client = useQueryClient();
  const router = useRouter();
  const refresh = useRefresh();
  const forget = useLastProfile((state) => state.forget);
  const seeOff = useOnboarding((state) => state.seeOff);
  const [working, setWorking] = useState<'reset' | 'delete'>();
  if (!profile) return null;
  const closed = (open: boolean) => {
    if (!open && !useAgentOverlay.getState().maintenance) setLast(undefined);
  };

  const reset = async () => {
    setWorking('reset');
    try {
      const { sessions, memories } = await panelApi().resetProfile(profile.id);
      toast.success(
        `${profile.name} forgot ${sessions === 1 ? '1 conversation' : `${sessions} conversations`} and ${
          memories === 1 ? '1 memory' : `${memories} memories`
        }.`,
      );
      // Its conversations are gone; so is what was kept of them.
      client.removeQueries({ queryKey: ['history', profile.id] });
      await refresh();
      dismiss();
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'The agent could not be reset.');
    } finally {
      setWorking(undefined);
    }
  };

  const remove = async () => {
    setWorking('delete');
    try {
      await panelApi().deleteProfile(profile.id);
      dismiss();
      // The stage says it is gone, in place of a toast. The address and the lists wait for it:
      // the chats are still fading behind it, and they read the agent they were showing.
      seeOff({ name: profile.name, avatar: profile.avatar }, () => {
        client.setQueryData(queries.profiles().queryKey, (profiles = []) =>
          profiles.filter((item) => item.id !== profile.id),
        );
        client.removeQueries({ queryKey: ['history', profile.id] });
        forget(profile.id);
        // The chats screen opens the next agent's chats, or offers to create one.
        router.replace('/');
      });
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'The agent could not be deleted.');
    } finally {
      setWorking(undefined);
    }
  };

  return (
    <>
      <ConfirmDialog
        open={Boolean(found) && request?.kind === 'reset'}
        onOpenChange={(open) => !open && dismiss()}
        onOpenChangeComplete={closed}
        title={`Reset ${profile.name}?`}
        phrase={profile.name}
        action="Reset agent"
        run={() => void reset()}
        busy={working === 'reset'}
      >
        It forgets every conversation, memory and bit of activity. Who it is, its channels, its
        contacts and its Artifacts stay. This cannot be undone.
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(found) && request?.kind === 'delete'}
        onOpenChange={(open) => !open && dismiss()}
        onOpenChangeComplete={closed}
        title={`Delete ${profile.name}?`}
        phrase={profile.name}
        action="Delete agent"
        run={() => void remove()}
        busy={working === 'delete'}
      >
        Its conversations, memories, schedules and channels are deleted. Artifacts and their public
        links stay in the gateway library. This cannot be undone.
      </ConfirmDialog>
    </>
  );
}
