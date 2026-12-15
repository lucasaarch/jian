import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { type Channel, type ChannelChanges, channelsApi } from '../../api/channels';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { channelsQuery, contactsQuery } from '../../queries/channels';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { Page } from '../ui/Page';
import { ChannelToggle } from './ChannelToggle';
import { ConnectChannel } from './ConnectChannel';
import { channelLabel, channelTypeLabels } from './channelLabels';
import { WhatsAppConnection } from './WhatsAppConnection';

export function ChannelsPage({ agent }: { agent: WorkspaceAgent }) {
  const { gatewayId, id: agentId } = agent;
  const client = useQueryClient();
  const options = channelsQuery(gatewayId, agentId);
  const list = useQuery(options);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<Channel>();
  const channel = list.data?.find(({ id }) => id === selected?.id) ?? selected;
  const [removing, setRemoving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: ChannelChanges }) =>
      channelsApi.update(gatewayId, agentId, id, changes),
    onSuccess: async (next) => {
      setSelected((current) => (current?.id === next.id ? next : current));
      client.setQueryData(options.queryKey, (previous) =>
        previous?.map((item) => (item.id === next.id ? next : item)),
      );
      await client.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => channelsApi.disconnect(gatewayId, agentId, id),
    onSuccess: (_, id) => {
      setSelected((current) => (current?.id === id ? undefined : current));
      setConfirmOpen(false);
      setRemoving(false);
      void client.invalidateQueries({ queryKey: options.queryKey });
      void client.invalidateQueries({ queryKey: contactsQuery(gatewayId, agentId).queryKey });
    },
  });
  if (channel) {
    return (
      <Page
        title={channelLabel(channel)}
        byline={channelTypeLabels[channel.type]}
        outer={{ label: 'Channels', onGo: () => setSelected(undefined) }}
      >
        <Card className="grid gap-4">
          <ChannelToggle
            label="Enabled"
            description="Allow this channel to receive new conversations."
            checked={channel.enabled}
            disabled={update.isPending}
            onChange={(enabled) => update.mutate({ id: channel.id, changes: { enabled } })}
          />
          <ChannelToggle
            label="Allow all contacts"
            description="Let new contacts message the agent without manual approval."
            checked={channel.allowAllContacts}
            disabled={update.isPending}
            onChange={(allowAllContacts) =>
              update.mutate({ id: channel.id, changes: { allowAllContacts } })
            }
          />
          {channel.webhookPath ? (
            <p className="wrap-anywhere text-sm text-muted">
              Webhook path <code>{channel.webhookPath}</code>
            </p>
          ) : null}
          {channel.type === 'api' ? (
            <p className="text-sm text-muted">
              OpenAI-compatible API path <code>/openai/v1</code>
            </p>
          ) : null}
          {update.error ? (
            <p role="alert" className="text-bad">
              {update.error.message}
            </p>
          ) : null}
        </Card>
        {channel.type === 'whatsapp' ? (
          <WhatsAppConnection gatewayId={gatewayId} agentId={agentId} channelId={channel.id} />
        ) : null}
        <Button
          type="button"
          size="field"
          variant="danger"
          className="w-fit"
          onClick={() => {
            setRemoving(true);
            setConfirmOpen(true);
          }}
        >
          Disconnect channel
        </Button>
        {removing ? (
          <DeleteConfirmationDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            onExitComplete={() => setRemoving(false)}
            name={channelLabel(channel)}
            title="Disconnect channel?"
            action="Disconnect channel"
            busy={disconnect.isPending}
            error={disconnect.error?.message}
            onConfirm={() => disconnect.mutate(channel.id)}
          >
            New messages from this channel will stop reaching the agent.
          </DeleteConfirmationDialog>
        ) : null}
      </Page>
    );
  }

  return (
    <Page
      title="Channels"
      actions={
        <Button type="button" size="field" onClick={() => setAdding(true)}>
          <Plus size={14} aria-hidden="true" />
          Connect channel
        </Button>
      }
    >
      {list.isPending ? <Card role="status">Loading channels…</Card> : null}
      {list.error ? (
        <Card role="alert">
          <p>{list.error.message}</p>
          <Button type="button" size="sm" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </Card>
      ) : null}
      {list.data?.length === 0 ? <Card>No connected channels.</Card> : null}
      {list.data?.length ? (
        <Card padding="none" className="divide-y divide-glass-edge">
          {list.data.map((item) => (
            <button
              type="button"
              key={item.id}
              onClick={() => setSelected(item)}
              className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              <span className="min-w-0 flex-1 truncate font-medium">{channelLabel(item)}</span>
              <span className="text-sm text-muted">{channelTypeLabels[item.type]}</span>
              <span className="text-sm text-muted">{item.enabled ? 'Enabled' : 'Disabled'}</span>
            </button>
          ))}
        </Card>
      ) : null}
      {adding ? (
        <ConnectChannel
          gatewayId={gatewayId}
          agentId={agentId}
          onClose={() => setAdding(false)}
          onConnected={(next) => {
            setAdding(false);
            setSelected(next);
            void client.invalidateQueries({ queryKey: options.queryKey });
          }}
        />
      ) : null}
    </Page>
  );
}
