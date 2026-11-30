import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useGatewayMutations } from '../../hooks/useGatewayApi';
import { useChannels } from '../../hooks/useInspector';
import { listChannelAccounts, readChannelState } from '../../platform/gatewayApi';
import { Button } from '../Button';
import { ChannelStep } from '../creation/ChannelStep';
import { Dialog } from '../Dialog';
import { Group, Row } from './parts';

const names: Record<string, string> = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  discord: 'Discord',
  slack: 'Slack',
  teams: 'Teams',
};

const states: Record<string, string> = {
  connected: 'Connected',
  pairing: 'Waiting to be paired',
  needs_pairing: 'Not paired',
  disconnected: 'Off',
  logged_out: 'Signed out',
};

/** Where else an agent is reached, and the way to one more. */
export function ChannelsGroup({ gatewayUrl, agentId }: { gatewayUrl: string; agentId: string }) {
  const mutations = useGatewayMutations(gatewayUrl);
  // A build without channels has no route for them.
  const { data: accounts } = useChannels(gatewayUrl, agentId);
  const [open, setOpen] = useState(false);
  if (!accounts) return null;

  return (
    <Group title="Channels">
      {accounts.map(({ id, provider, status }) => (
        <Row
          key={id}
          title={names[provider] ?? provider}
          note={states[status] ?? status.replaceAll('_', ' ')}
        >
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
            Manage<span className="sr-only"> {names[provider] ?? provider}</span>
          </Button>
        </Row>
      ))}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-11 items-center gap-4 px-5 text-left text-[13px] text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <Plus size={15} aria-hidden="true" /> Connect a channel
      </button>
      <Dialog open={open} onOpenChange={setOpen} title="Channels" size="page">
        <div className="p-7">
          <ChannelStep
            gatewayUrl={gatewayUrl}
            agentId={agentId}
            listChannels={(signal) => listChannelAccounts(gatewayUrl, agentId, signal)}
            createChannel={(request) => mutations.createChannel(agentId, request)}
            pairChannel={mutations.pairChannel}
            readChannel={(id, signal) => readChannelState(gatewayUrl, id, signal)}
          />
        </div>
      </Dialog>
    </Group>
  );
}
