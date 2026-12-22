'use client';

import { panelFeatureOf } from '@jian/contracts';
import { MessagesSquare } from 'lucide-react';
import { Suspense, useEffect } from 'react';
import { Page, SettingsLayout, type SettingsPage } from '../kit';
import { agentItemsPath, agentPath } from '../lib/navigation';
import { useContacts } from '../lib/query/agent';
import { type AgentSettingsPage, useAgentOverlay } from '../lib/stores/agent-overlay';
import { useUsage } from '../lib/usage';
import { usePathname, useRouter, useSearchParams } from '../platform/navigation';
import { AgentEditDialog } from './agent-edit-dialog';
import { AgentMaintenanceDialog } from './agent-maintenance-dialog';
import { ChannelsPage, ChannelsWaiting } from './customize/channels-page';

/**
 * Old agent addresses still open their corresponding screen or settings overlay.
 */
function askedAt(
  pathname: string,
): AgentSettingsPage | 'edit' | 'sessions' | 'skills' | 'memories' | undefined {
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

function AgentSettingsOverlay() {
  const asked = useAgentOverlay((state) => state.settings);
  const select = useAgentOverlay((state) => state.openSettings);
  const close = useAgentOverlay((state) => state.closeSettings);
  const contacts = useContacts();
  const pending = contacts.filter((contact) => contact.status === 'pending').length;
  const page = asked ?? 'channels';
  useUsage(asked && panelFeatureOf(`agent_${page}`));
  const pages: SettingsPage[] = [
    {
      id: 'channels',
      label: 'Channels',
      icon: <MessagesSquare size={15} />,
      keywords: ['whatsapp', 'telegram', 'email', 'api', 'connect', 'contacts'],
      ...(pending > 0 ? { trailing: <WaitingCount count={pending} /> } : {}),
    },
  ];

  return (
    <Page open={Boolean(asked)} onClose={close} title="Agent settings">
      <SettingsLayout
        onBack={close}
        pages={pages}
        current={page}
        onSelect={(next) => select(next as AgentSettingsPage)}
        startOnPage
        searchLabel="Search agent settings"
        backLabel="Agent settings"
      >
        <Suspense fallback={<ChannelsWaiting />}>
          <ChannelsPage />
        </Suspense>
      </SettingsLayout>
    </Page>
  );
}

/** What opens over the agent's conversation, wherever in the app it was asked from. */
export function AgentOverlays({ profileId }: { profileId: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const openSettings = useAgentOverlay((state) => state.openSettings);
  const openEditor = useAgentOverlay((state) => state.openEditor);
  const confirmMaintenance = useAgentOverlay((state) => state.confirmMaintenance);
  const asked = askedAt(pathname);
  const action = useSearchParams().get('agentAction');
  useEffect(() => {
    if (!asked) return;
    if (asked === 'skills' || asked === 'memories' || asked === 'sessions') {
      router.replace(
        asked === 'sessions' ? agentPath(profileId, 'sessions') : agentItemsPath(profileId, asked),
      );
      return;
    }
    if (asked === 'edit' && (action === 'reset' || action === 'delete'))
      confirmMaintenance(profileId, action);
    else if (asked === 'edit') openEditor(profileId);
    else openSettings(asked);
    router.replace(agentPath(profileId, 'sessions'));
  }, [action, asked, confirmMaintenance, openEditor, openSettings, profileId, router]);

  return (
    <>
      <AgentSettingsOverlay />
      <AgentEditDialog />
      <AgentMaintenanceDialog />
    </>
  );
}
