'use client';

import { ContactRound, Crown, MessageSquare, UserRound, UsersRound } from 'lucide-react';
import { useState } from 'react';
import {
  contactActions,
  requestNote,
  roomLine,
  roommates,
} from '../../components/channels/contacts';
import { kinds } from '../../components/channels/kinds';
import {
  Action,
  FilterSelect,
  HoverTip,
  InfoTip,
  PageBody,
  PageHeading,
  PageToolbar,
  SearchField,
  SwitchControl,
  surfaceCard,
} from '../../kit';
import type { Channel, Contact } from '../../lib/api';
import { useGatewayMode } from '../../lib/gateway-mode';
import { agentPath } from '../../lib/navigation';
import { useAgent, useChannels, useContacts, useGroups } from '../../lib/query/agent';
import { useNoInspector } from '../../lib/stores/screen';
import { useActions } from '../../lib/workspace';
import { useRouter } from '../../platform/navigation';
import { ChannelMark, channelLabel } from './channel-title';

const statuses = [
  { value: 'pending', label: 'Pending', icon: <span className="size-2 rounded-full bg-warn" /> },
  { value: 'approved', label: 'Approved', icon: <span className="size-2 rounded-full bg-good" /> },
  { value: 'blocked', label: 'Blocked', icon: <span className="size-2 rounded-full bg-bad" /> },
];
const order = { pending: 0, approved: 1, blocked: 2 };
const alphabet = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
function address(id: string) {
  return id
    .replace(/^(\d+)@(?:c\.us|s\.whatsapp\.net)$/, '+$1')
    .replace(/^(-?\d+)(?:@(?:lid|g\.us))?$/, 'ID $1');
}
const nameOf = (contact: Contact) => contact.displayName?.trim() || address(contact.actorId);

export function ContactsPage() {
  useNoInspector();
  const server = useGatewayMode() === 'server';
  const [search, setSearch] = useState('');
  const [type, setType] = useState('all');
  const [status, setStatus] = useState('all');
  const channels = new Map(
    useChannels()
      .filter((c) => !c.revokedAt)
      .map((c) => [c.id, c]),
  );
  const contacts = useContacts().filter((c) => channels.has(c.channelId));
  const term = search.trim().toLowerCase();
  const matches = contacts
    .filter(
      (c) =>
        (type === 'all' || c.type === type) &&
        (status === 'all' || c.status === status) &&
        [
          nameOf(c),
          address(c.actorId),
          channelLabel(c.type),
          channels.get(c.channelId)?.emailAddress,
          c.scope,
        ].some((text) => text?.toLowerCase().includes(term)),
    )
    .sort((a, b) => order[a.status] - order[b.status] || alphabet.compare(nameOf(a), nameOf(b)));
  return (
    <div className="flex h-full min-h-0">
      <PageBody labelledBy="contacts-title">
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <PageHeading id="contacts-title" title="Contacts" />
          <PageToolbar>
            <div className="@container w-full min-w-0">
              <div className="grid grid-cols-2 gap-2 @min-[30rem]:grid-cols-[minmax(0,1fr)_10rem_10rem]">
                <SearchField
                  label="Search contacts"
                  value={search}
                  onValueChange={setSearch}
                  className="col-span-2 @min-[30rem]:col-span-1"
                />
                <FilterSelect
                  label="Channel type"
                  value={type}
                  onValueChange={setType}
                  options={[
                    { value: 'all', label: 'All channels' },
                    ...kinds
                      .filter((k) => server || k.type === 'telegram' || k.type === 'whatsapp')
                      .map((k) => ({ value: k.type, label: channelLabel(k.type) })),
                  ]}
                />
                <FilterSelect
                  label="Contact status"
                  value={status}
                  onValueChange={setStatus}
                  options={[{ value: 'all', label: 'All statuses' }, ...statuses]}
                />
              </div>
            </div>
          </PageToolbar>
          {matches.length ? (
            <div className="grid min-w-0 grid-cols-1 gap-3">
              {matches.map((contact) => {
                const channel = channels.get(contact.channelId);
                return (
                  channel && <ContactCard key={contact.id} contact={contact} channel={channel} />
                );
              })}
            </div>
          ) : (
            <div
              className={`${surfaceCard} grid justify-items-center gap-2 p-7 text-center text-sm`}
            >
              <ContactRound className="text-muted" size={24} />
              <h2 className="font-medium">
                {contacts.length ? 'No matching contacts' : 'No contacts yet'}
              </h2>
              {contacts.length ? (
                <Action
                  tone="outline"
                  size="field"
                  onClick={() => {
                    setSearch('');
                    setType('all');
                    setStatus('all');
                  }}
                >
                  Clear filters
                </Action>
              ) : (
                <p className="text-muted">
                  People and groups appear here when they message this agent through a connected
                  channel.
                </p>
              )}
            </div>
          )}
        </div>
      </PageBody>
    </div>
  );
}

function ContactCard({ contact, channel }: { contact: Contact; channel: Channel }) {
  const { id } = useAgent();
  const actions = useActions();
  const router = useRouter();
  const answers = contactActions(actions, id, channel);
  const [failed, setFailed] = useState<string>();
  const [replies, setReplies] = useState<boolean>();
  async function toggleReplies(on: boolean) {
    setReplies(on);
    try {
      await actions.mutate(
        () => actions.api.updateContact(id, contact.id, { aiEnabled: on }),
        on ? 'AI replies enabled.' : 'AI replies disabled.',
      );
    } finally {
      setReplies(undefined);
    }
  }
  const name = nameOf(contact);
  const group = contact.scope === 'group';
  const approved = contact.status === 'approved';
  const chat = channel.type === 'whatsapp' || channel.type === 'telegram';
  const Fallback = group ? UsersRound : UserRound;
  const initials = contact.displayName
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => Array.from(w)[0])
    .join('')
    .toUpperCase();
  const session = contact.sessionId;
  return (
    <section
      aria-label={name}
      className={`${surfaceCard} @container grid min-w-0 grid-cols-1 gap-3 p-4 transition-opacity ${contact.status === 'blocked' ? 'opacity-60 hover:opacity-100 focus-within:opacity-100' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-2 @min-[23rem]:gap-3">
        <div className="flex min-w-0 flex-[1_1_7.5rem] items-center gap-2 @min-[23rem]:gap-3">
          <div
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-ink/10 text-sm font-medium"
          >
            {contact.avatar && failed !== contact.avatar ? (
              <img
                alt=""
                loading="lazy"
                className="size-full object-cover"
                src={contact.avatar}
                onError={() => setFailed(contact.avatar)}
              />
            ) : (
              initials || <Fallback size={18} />
            )}
          </div>
          <div className="grid min-w-0 gap-0.5">
            <h2 className="truncate text-sm font-medium" title={name}>
              {name}
            </h2>
            <div
              className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted"
              title={address(contact.actorId)}
            >
              <ChannelMark type={channel.type} />
              <span className="truncate">
                {channelLabel(channel.type)}
                {group ? ' · Group' : ''}
                {contact.displayName && !group && (
                  <span className="@max-[23rem]:hidden"> · {address(contact.actorId)}</span>
                )}
              </span>
            </div>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1 @min-[23rem]:gap-2">
          {contact.status === 'pending' && (
            <InfoTip label="What approving does">{requestNote(channel, contact)}</InfoTip>
          )}
          {chat && approved && !group && (
            <HoverTip
              tip={
                contact.isOwner
                  ? 'Remove owner identity'
                  : 'Make this contact the only Owner for this agent. They can approve actions in this chat.'
              }
            >
              <Action
                tone="quiet"
                size="field"
                aria-label={`Owner · ${name}`}
                aria-pressed={contact.isOwner}
                disabled={actions.busy}
                onClick={() => void answers.setOwner(contact, !contact.isOwner)}
              >
                <Crown
                  size={15}
                  aria-hidden="true"
                  className={contact.isOwner ? 'fill-current text-warn' : 'text-muted'}
                />
                <span className="@max-[23rem]:hidden">Owner</span>
              </Action>
            </HoverTip>
          )}
          <FilterSelect
            label={`Access for ${name}`}
            className="w-30 @min-[23rem]:w-32"
            disabled={actions.busy}
            value={contact.status}
            options={statuses.filter((s) => s.value !== 'pending' || contact.status === 'pending')}
            onValueChange={(next) => {
              if (next === contact.status) return;
              if (next === 'approved') void answers.approve(contact);
              if (next === 'blocked') void answers.refuse(contact);
            }}
          />
        </div>
      </div>
      {group && <GroupAgents contact={contact} />}
      {contact.status === 'pending' && (
        <p className="line-clamp-3 text-[13px] text-muted [overflow-wrap:anywhere]">
          {group ? 'Approving covers everyone in this group.' : contact.message}
        </p>
      )}
      {(session || channel.type !== 'api') && (
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-glass-edge pt-3 text-[13px] text-muted">
          {session && (
            <Action
              tone="quiet"
              size="small"
              onClick={() => router.push(agentPath(id, `sessions/${encodeURIComponent(session)}`))}
            >
              <MessageSquare size={14} />
              View conversation
            </Action>
          )}
          {channel.type !== 'api' && (
            <span className="flex items-center gap-2">
              AI replies
              <SwitchControl
                label={`AI replies for ${name}`}
                checked={approved && (replies ?? contact.aiEnabled !== false)}
                disabled={!approved || actions.busy}
                onCheckedChange={(on) => void toggleReplies(on)}
              />
            </span>
          )}
        </div>
      )}
    </section>
  );
}
function GroupAgents({ contact }: { contact: Contact }) {
  const others = roommates(contact, useGroups(), useAgent().id);
  return others.length ? <p className="text-xs text-muted">{roomLine(others)}</p> : null;
}
