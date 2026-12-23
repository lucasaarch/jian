'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  connectChannel,
  connectedMessage,
  type IngressSecret,
} from '../../components/channels/connect';
import { kinds } from '../../components/channels/kinds';
import { Action, ConfirmDialog, PageBody, PageHeading, StatusPill, surfaceCard } from '../../kit';
import type { Channel, ChannelType, NewChannel } from '../../lib/api';
import { useGatewayMode } from '../../lib/gateway-mode';
import { agentItemsPath } from '../../lib/navigation';
import { useAgent, useChannels } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useNoInspector } from '../../lib/stores/screen';
import { useUsage } from '../../lib/usage';
import { useActions } from '../../lib/workspace';
import { useRouter, useSearchParams } from '../../platform/navigation';
import { ChannelAddDialog } from './channel-add-dialog';
import { ChannelDetail } from './channel-detail';
import { ChannelSecretDialog } from './channel-secret-dialog';
import { ChannelMark, channelLabel, useDevice } from './channel-title';

export function ChannelsPage() {
  useNoInspector();
  useUsage('agent_channels');
  const { api, mutate, busy } = useActions();
  const { id } = useAgent();
  const channels = useChannels().filter((item) => !item.revokedAt);
  const server = useGatewayMode() === 'server';
  const client = useQueryClient();
  const router = useRouter();
  const path = agentItemsPath(id, 'channels');
  const selected = useSearchParams().get('channel');
  const channel = channels.find((item) => item.id === selected);
  const [adding, setAdding] = useState<ChannelType>();
  const [addOpen, setAddOpen] = useState(false);
  const [round, setRound] = useState(0);
  const [secret, setSecret] = useState<IngressSecret>();
  const [secretOpen, setSecretOpen] = useState(false);
  const [removing, setRemoving] = useState<Channel>();
  const [asking, setAsking] = useState(false);

  function open(item: Channel) {
    router.push(`${path}?channel=${encodeURIComponent(item.id)}`);
  }
  function disconnect(item: Channel) {
    setRemoving(item);
    setAsking(true);
  }
  const connect = (request: NewChannel) =>
    mutate(async () => {
      const next = await connectChannel(api, id, request, {
        pairing: () => {},
        secret: (value) => {
          setSecret(value);
          setSecretOpen(true);
        },
      });
      // Never retain a one-time webhook token in the query cache.
      const {
        webhookToken: _token,
        webhookRegistered: _registered,
        webhookError: _error,
        ...created
      } = next;
      client.setQueryData<Channel[]>(keys.channels(id), (previous) => [
        ...(previous ?? []).filter((c) => c.id !== created.id),
        created,
      ]);
      open(created);
    }, connectedMessage(request.type));

  return (
    <div className="flex h-full min-h-0">
      {channel ? (
        <ChannelDetail key={channel.id} channel={channel} disconnect={() => disconnect(channel)} />
      ) : (
        <PageBody labelledBy="channels-title">
          <PageHeading
            title="Channels"
            id="channels-title"
            description="Choose where your agent can chat and who can get in touch."
          />
          <div className="grid min-w-0 gap-2.5" aria-busy={busy}>
            {kinds
              .filter(({ type }) => server || type === 'whatsapp' || type === 'telegram')
              .map(({ type }) => {
                const item = channels.find((c) => c.type === type);
                return (
                  <ChannelCard
                    key={type}
                    type={type}
                    item={item}
                    open={open}
                    add={() => {
                      if (type === 'whatsapp') void connect({ type });
                      else {
                        setAdding(type);
                        setAddOpen(true);
                        setRound((r) => r + 1);
                      }
                    }}
                  />
                );
              })}
          </div>
        </PageBody>
      )}
      <ChannelAddDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        round={round}
        available={adding ? [adding] : []}
        busy={busy}
        connect={connect}
      />
      <ChannelSecretDialog open={secretOpen} onOpenChange={setSecretOpen} secret={secret} />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Disconnect channel?"
        phrase={removing ? channelLabel(removing.type) : ''}
        action="Disconnect"
        busy={busy}
        run={async () => {
          if (!removing) return;
          if (
            await mutate(async () => {
              if (removing.type !== 'whatsapp') return api.revokeChannel(id, removing.id);
              // Contacts and their conversations belong to the channel. Only unlink the device.
              const result = await api.disconnect(id, removing.id);
              const queryKey = keys.channelConnection(id, removing.id);
              await client.cancelQueries({ queryKey });
              client.setQueryData(queryKey, result);
              client.removeQueries({ queryKey: keys.channelQr(id, removing.id) });
            }, 'Channel disconnected.')
          ) {
            setAsking(false);
            if (channel?.id === removing.id) router.replace(path);
          }
        }}
      >
        {removing?.type === 'whatsapp'
          ? 'You’ll need to scan a new QR code to reconnect. Your contacts, Owner and conversations will stay here.'
          : 'The channel stops receiving messages. Approved contacts and their conversations are kept.'}
      </ConfirmDialog>
    </div>
  );
}

function ChannelCard({
  type,
  item,
  open,
  add,
}: {
  type: ChannelType;
  item: Channel | undefined;
  open: (channel: Channel) => void;
  add: () => void;
}) {
  const { api, busy, mutate } = useActions();
  const client = useQueryClient();
  const { data: device, isLoading } = useDevice(api, item);
  const label = channelLabel(type);
  const connected = item && (type !== 'whatsapp' || device?.status === 'connected');
  const action = isLoading ? 'Checking…' : connected ? 'Configure' : 'Connect';

  function activate() {
    if (!item) return add();
    if (device?.status !== 'disconnected' && device?.status !== 'error') return open(item);
    void mutate(async () => {
      const result = await api.connect(item.profileId, item.id);
      client.setQueryData(keys.channelConnection(item.profileId, item.id), result);
      open(item);
    }, 'Connection requested.');
  }

  return (
    <article
      aria-label={label}
      className={`${surfaceCard} flex min-h-12 flex-wrap items-center gap-2 px-3.5 py-1.5`}
    >
      <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <ChannelMark type={type} />
        {label}
      </h2>
      {connected && <StatusPill tone="good">Connected</StatusPill>}
      <Action
        className="ml-auto"
        tone="outline"
        size="field"
        aria-label={`${action} ${label}`}
        disabled={busy || isLoading}
        onClick={activate}
      >
        {action}
      </Action>
    </article>
  );
}
