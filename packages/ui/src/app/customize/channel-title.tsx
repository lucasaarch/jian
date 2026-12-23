'use client';

import { skipToken, useQuery } from '@tanstack/react-query';
import { Mail, Terminal } from 'lucide-react';
import { kindName } from '../../components/channels/connect';
import { TelegramLogo, WhatsAppLogo } from '../../components/ui';
import type { Channel, ChannelType, GatewayApi } from '../../lib/api';
import { keys } from '../../lib/query/keys';

/** A channel's mark: its app's logo, an envelope for email, a terminal for the owner's systems. */
export function ChannelMark({ type }: { type: ChannelType }) {
  if (type === 'telegram') return <TelegramLogo size={15} />;
  if (type === 'email') return <Mail size={15} className="text-muted" aria-hidden="true" />;
  if (type === 'api') return <Terminal size={15} className="text-muted" aria-hidden="true" />;
  return <WhatsAppLogo size={15} />;
}

/** A channel's name with its mark before it. */
export function ChannelTitle({ type }: { type: ChannelType }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ChannelMark type={type} />
      <span className="truncate">{kindName(type)}</span>
    </span>
  );
}

/**
 * Whether a WhatsApp device is linked, read once as the page shows it. Pairing reads the same
 * entry every few seconds, so a line follows the pairing it opened without asking again.
 */
export function useDevice(api: GatewayApi, channel?: Channel) {
  return useQuery({
    queryKey: keys.channelConnection(channel?.profileId ?? '', channel?.id ?? ''),
    queryFn:
      channel?.type === 'whatsapp'
        ? () => api.connection(channel.profileId, channel.id)
        : skipToken,
    retry: false,
  });
}

export const channelLabel = (type: ChannelType) =>
  type === 'whatsapp' ? 'WhatsApp' : kindName(type);
