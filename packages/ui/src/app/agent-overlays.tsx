'use client';

import { useEffect } from 'react';
import { agentItemsPath, agentPath } from '../lib/navigation';
import { useAgentOverlay } from '../lib/stores/agent-overlay';
import { usePathname, useRouter, useSearchParams } from '../platform/navigation';
import { AgentEditDialog } from './agent-edit-dialog';
import { AgentMaintenanceDialog } from './agent-maintenance-dialog';

/**
 * Old agent addresses still open their corresponding screen or settings overlay.
 */
function askedAt(
  pathname: string,
): 'channels' | 'edit' | 'sessions' | 'skills' | 'memories' | undefined {
  if (/^\/agents\/[^/]+(?:\/activity)?\/?$/.test(pathname)) return 'sessions';
  if (/^\/agents\/[^/]+\/(?:settings|customize\/secrets)\/?$/.test(pathname)) return 'edit';
  const customize = /^\/agents\/[^/]+\/customize(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!customize) return undefined;
  return customize[1] === 'memories' || customize[1] === 'channels' ? customize[1] : 'skills';
}

/** A count on a line of a list, of what is waiting there. */
export function WaitingCount({ count }: { count: number }) {
  return (
    <span className="grid h-4.5 min-w-4.5 place-items-center rounded-full bg-ink px-1 text-[10px] font-semibold text-canvas">
      {count}
      <span className="sr-only"> waiting for approval</span>
    </span>
  );
}

/** What opens over the agent's conversation, wherever in the app it was asked from. */
export function AgentOverlays({ profileId }: { profileId: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const openEditor = useAgentOverlay((state) => state.openEditor);
  const confirmMaintenance = useAgentOverlay((state) => state.confirmMaintenance);
  const asked = askedAt(pathname);
  const action = useSearchParams().get('agentAction');
  useEffect(() => {
    if (!asked) return;
    if (
      asked === 'channels' ||
      asked === 'skills' ||
      asked === 'memories' ||
      asked === 'sessions'
    ) {
      router.replace(
        asked === 'sessions' ? agentPath(profileId, 'sessions') : agentItemsPath(profileId, asked),
      );
      return;
    }
    if (asked === 'edit' && (action === 'reset' || action === 'delete'))
      confirmMaintenance(profileId, action);
    else if (asked === 'edit') openEditor(profileId);
    router.replace(agentPath(profileId, 'sessions'));
  }, [action, asked, confirmMaintenance, openEditor, profileId, router]);

  return (
    <>
      <AgentEditDialog />
      <AgentMaintenanceDialog />
    </>
  );
}
