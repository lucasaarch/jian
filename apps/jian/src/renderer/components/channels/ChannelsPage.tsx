import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Settings2, Unplug } from 'lucide-react';
import { useState } from 'react';
import { type Channel, type ChannelChanges, channelsApi } from '../../api/channels';
import { useOverlaySelection } from '../../hooks/useOverlaySelection';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { channelsQuery, contactsQuery } from '../../queries/channels';
import { ProviderAccountRow, ProviderSettingsCard } from '../providers/ProviderSettingsCard';
import { Button } from '../ui/Button';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { Page } from '../ui/Page';
import { ChannelDetail } from './ChannelDetail';
import { ChannelIcon } from './ChannelIcon';
import { ConnectTelegram } from './ConnectTelegram';
import { channelLabel, channelOptions } from './channelLabels';

export function ChannelsPage({ agent }: { agent: WorkspaceAgent }) {
  const { gatewayId, id: agentId } = agent;
  const client = useQueryClient();
  const options = channelsQuery(gatewayId, agentId);
  const list = useQuery(options);
  const [addingTelegram, setAddingTelegram] = useState(false);
  const [selected, setSelected] = useState<Channel>();
  const channel = list.data?.find(({ id }) => id === selected?.id) ?? selected;
  const removal = useOverlaySelection<Channel>();
  function connected(next: Channel) {
    setAddingTelegram(false);
    setSelected(next);
    void client.invalidateQueries({ queryKey: options.queryKey });
  }
  const pair = useMutation({
    mutationFn: () => channelsApi.connect(gatewayId, agentId, { type: 'whatsapp' }),
    onSuccess: ({ channel }) => connected(channel),
  });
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
      removal.close();
      void client.invalidateQueries({ queryKey: options.queryKey });
      void client.invalidateQueries({ queryKey: contactsQuery(gatewayId, agentId).queryKey });
    },
  });
  function confirmDisconnect(item: Channel) {
    disconnect.reset();
    removal.show(item);
  }
  const target = removal.selection;
  const confirmation = target ? (
    <DeleteConfirmationDialog
      open={removal.open}
      onOpenChange={(open) => {
        if (!open) removal.close();
      }}
      onExitComplete={removal.onExitComplete}
      name={channelLabel(target)}
      title="Disconnect channel?"
      action="Disconnect channel"
      busy={disconnect.isPending}
      error={disconnect.error?.message}
      onConfirm={() => disconnect.mutate(target.id)}
    >
      New messages from this channel will stop reaching the agent.
    </DeleteConfirmationDialog>
  ) : null;
  if (channel) {
    return (
      <>
        <ChannelDetail
          agent={agent}
          channel={channel}
          onBack={() => setSelected(undefined)}
          onDisconnect={() => confirmDisconnect(channel)}
          busy={update.isPending || disconnect.isPending}
          error={update.error?.message}
          onChange={(changes) => update.mutate({ id: channel.id, changes })}
        />
        {confirmation}
      </>
    );
  }

  const busy = list.isPending || pair.isPending || disconnect.isPending;
  return (
    <Page title="Channels">
      {list.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
          <p>{list.error.message}</p>
          <Button type="button" size="field" variant="ghost" onClick={() => void list.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      <div aria-busy={busy} className="grid gap-2.5">
        {channelOptions.map(({ value: type, label: name }) => (
          <ProviderSettingsCard
            key={type}
            heading="h2"
            name={name}
            icon={<ChannelIcon type={type} />}
            action={
              <Button
                type="button"
                size="field"
                aria-label={`Connect ${name}`}
                disabled={busy}
                onClick={() => {
                  if (type === 'whatsapp') pair.mutate();
                  else setAddingTelegram(true);
                }}
              >
                {type === 'whatsapp' && pair.isPending ? 'Connecting…' : 'Connect'}
              </Button>
            }
          >
            {list.data
              ?.filter((item) => item.type === type)
              .map((item) => {
                const open = () => setSelected(item);
                return (
                  <ProviderAccountRow
                    key={item.id}
                    name={channelLabel(item)}
                    detail={`${item.enabled ? 'Enabled' : 'Disabled'} · ${new Date(item.createdAt).toLocaleString()}`}
                    tooltip="Channel actions"
                    disabled={busy}
                    onOpen={open}
                    actions={[
                      { label: 'Channel settings', icon: Settings2, run: open },
                      {
                        label: 'Disconnect…',
                        icon: Unplug,
                        danger: true,
                        run: () => confirmDisconnect(item),
                      },
                    ]}
                  />
                );
              })}
            {type === 'whatsapp' && pair.error ? (
              <p role="alert" className="px-3.5 pb-3 text-sm text-bad">
                {pair.error.message}
              </p>
            ) : null}
          </ProviderSettingsCard>
        ))}
      </div>
      {confirmation}
      {addingTelegram ? (
        <ConnectTelegram
          gatewayId={gatewayId}
          agentId={agentId}
          onClose={() => setAddingTelegram(false)}
          onConnected={connected}
        />
      ) : null}
    </Page>
  );
}
