import { AGENT_SESSION_CHANNEL, GATEWAY_SESSION_CHANNEL } from '@jian/contracts';
import type { Channel, Session } from '../lib/api';

type ChannelKind = 'whatsapp' | 'telegram' | 'email' | 'api' | 'agents';

export type ChatSection =
  | { id: 'pinned'; kind: 'pinned'; name: string; sessions: Session[] }
  | { id: 'recent'; kind: 'recent'; name: string; sessions: Session[] }
  | { id: ChannelKind; kind: 'channel'; channel: ChannelKind; name: string; sessions: Session[] };

const channelSections: { channel: ChannelKind; name: string }[] = [
  { channel: 'whatsapp', name: 'WhatsApp' },
  { channel: 'telegram', name: 'Telegram' },
  { channel: 'email', name: 'Email' },
  { channel: 'api', name: 'API Server' },
  { channel: 'agents', name: 'Agents' },
];

/** A channel the app does not know is the API's. */
export function channelKind(channel: string): ChannelKind {
  if (channel === 'whatsapp') return 'whatsapp';
  if (channel === 'telegram') return 'telegram';
  if (channel === 'email') return 'email';
  if (channel === AGENT_SESSION_CHANNEL) return 'agents';
  return 'api';
}

export const lastAt = (session: Session) => session.lastMessage?.at ?? session.createdAt;
const newestFirst = (a: Session, b: Session) => lastAt(b).localeCompare(lastAt(a));

/** The caller selects the agent. Keep its chats together in activity order. */
export function chatSections({
  sessions,
  channels,
}: {
  sessions: Session[];
  channels: Channel[];
}): ChatSection[] {
  const pinned = sessions.filter((session) => session.pinned).sort(newestFirst);
  const sorted = sessions.filter((session) => !session.pinned).sort(newestFirst);
  const chats = sorted.filter((session) => session.channel === GATEWAY_SESSION_CHANNEL);
  const others = sorted.filter((session) => session.channel !== GATEWAY_SESSION_CHANNEL);
  const connected = new Set(
    channels.filter((channel) => !channel.revokedAt).map((channel) => channelKind(channel.type)),
  );
  const byChannel = channelSections
    .map(({ channel, name }) => ({
      id: channel,
      kind: 'channel' as const,
      channel,
      name,
      sessions: others.filter((session) => channelKind(session.channel) === channel),
    }))
    .filter((section) => section.sessions.length > 0 || connected.has(section.channel));

  return [
    ...(pinned.length
      ? [{ id: 'pinned' as const, kind: 'pinned' as const, name: 'Pinned', sessions: pinned }]
      : []),
    { id: 'recent' as const, kind: 'recent' as const, name: 'Recent', sessions: chats },
    ...byChannel,
  ];
}
