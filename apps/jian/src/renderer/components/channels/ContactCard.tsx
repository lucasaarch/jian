import { useQuery } from '@tanstack/react-query';
import { Crown, Link2, MessageSquare, UserRound, UsersRound } from 'lucide-react';
import { useInView } from 'motion/react';
import { useId, useRef, useState } from 'react';
import type { ContactChanges } from '../../api/channels';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { contactAvatarQuery } from '../../queries/channels';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Select } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { Tooltip } from '../ui/Tooltip';
import { ChannelIcon } from './ChannelIcon';
import { channelLabel, channelTypeLabel } from './channelLabels';
import { type ContactEntry, contactAddress, contactName, contactSource } from './contactLabels';

function dot(color: string) {
  return <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${color}`} />;
}
export const statuses = [
  { value: 'pending', label: 'Pending', icon: dot('bg-warn') },
  { value: 'approved', label: 'Approved', icon: dot('bg-good') },
  { value: 'blocked', label: 'Blocked', icon: dot('bg-bad') },
] as const;

function ContactAvatar({ agent, entry }: { agent: WorkspaceAgent; entry: ContactEntry }) {
  const { contact } = entry;
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref, { margin: '100px' });
  const [failed, setFailed] = useState<string>();
  const { data } = useQuery({
    ...contactAvatarQuery(agent.gatewayId, agent.id, contact.id),
    enabled: visible,
  });
  const initials = contact.title
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();
  const Fallback = contact.scope === 'group' ? UsersRound : UserRound;
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-ink/10 font-medium"
    >
      {data?.avatar && failed !== data.avatar ? (
        <img
          alt=""
          className="size-full object-cover"
          src={data.avatar}
          onError={() => setFailed(data.avatar ?? undefined)}
        />
      ) : (
        initials || <Fallback size={18} />
      )}
    </div>
  );
}

export function ContactCard({
  agent,
  entry,
  peer,
  disabled,
  onChange,
  onHistory,
  onLink,
}: {
  agent: WorkspaceAgent;
  entry: ContactEntry;
  peer?: ContactEntry;
  disabled: boolean;
  onChange: (changes: ContactChanges) => void;
  onHistory: () => void;
  onLink?: () => void;
}) {
  const { contact, channel } = entry;
  const name = contactName(contact);
  const label = useId();
  const muted = contact.status === 'blocked';
  const source = contactSource(entry);
  const account = contactAddress(channelLabel(channel));
  return (
    <Card
      as="section"
      aria-label={name}
      className={`@container grid gap-3 transition-opacity ${muted ? 'opacity-60 hover:opacity-100 focus-within:opacity-100' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-[1_1_9rem] items-center gap-3">
          <ContactAvatar agent={agent} entry={entry} />
          <div className="grid min-w-0 gap-0.5">
            <h2 className="truncate font-medium" title={name}>
              {name}
            </h2>
            <div
              className="flex min-w-0 items-center gap-1.5 text-sm text-muted"
              title={`${source} · via ${account}`}
            >
              <ChannelIcon type={channel.type} compact />
              <span className="truncate">
                {channelTypeLabel(channel.type)}
                {contact.scope === 'group' ? ' · Group' : ''}
                {contact.title && contact.address.endsWith('@s.whatsapp.net') ? (
                  <span className="@max-[23rem]:hidden"> · {contactAddress(contact.address)}</span>
                ) : null}
              </span>
            </div>
          </div>
        </div>
        <div className="w-32 max-w-full shrink-0">
          <Select
            label={`Access for ${name}`}
            look="field"
            compact
            options={statuses}
            value={contact.status}
            disabled={disabled}
            onChange={(value) => {
              const status = statuses.find((item) => item.value === value)?.value;
              if (status) onChange({ status });
            }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-glass-edge pt-3">
        {contact.scope === 'direct' && contact.status === 'approved' ? (
          <Tooltip
            label={
              contact.isOwner
                ? 'Remove owner identity'
                : 'Mark this contact as the owner on this channel'
            }
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2"
              aria-pressed={contact.isOwner}
              aria-label={`Owner · ${name}`}
              disabled={disabled}
              onClick={() => onChange({ isOwner: !contact.isOwner })}
            >
              <Crown
                size={15}
                aria-hidden="true"
                className={contact.isOwner ? 'fill-current text-warn' : 'text-muted'}
              />
              <span className={contact.isOwner ? '' : '@max-[30rem]:hidden'}>Owner</span>
            </Button>
          </Tooltip>
        ) : null}
        {contact.conversationId ? (
          <Tooltip label="View conversation">
            <Button
              size="sm"
              variant="ghost"
              aria-label="View conversation"
              className="-ml-2"
              onClick={onHistory}
            >
              <MessageSquare size={14} aria-hidden="true" />
              <span className="@max-[24rem]:hidden">View conversation</span>
            </Button>
          </Tooltip>
        ) : null}
        {onLink ? (
          <Button
            size="sm"
            variant="ghost"
            className={`max-w-[min(15rem,50%)] ${!contact.conversationId ? '-ml-2' : ''}`}
            onClick={onLink}
            disabled={disabled}
          >
            <Link2 className="shrink-0" size={15} aria-hidden="true" />
            <span className="truncate">
              {peer
                ? `${contactName(peer.contact)} on ${channelTypeLabel(peer.channel.type)}`
                : contact.personId
                  ? 'Linked contact'
                  : 'Link contact'}
            </span>
          </Button>
        ) : null}
        <div
          className={`flex items-center gap-2 ${contact.conversationId || onLink || (contact.scope === 'direct' && contact.status === 'approved') ? 'ml-auto' : 'w-full justify-between'}`}
        >
          <span id={label} className="text-sm text-muted">
            AI replies
          </span>
          <span className="sr-only" id={`${label}-hint`}>
            {contact.status === 'approved'
              ? `Let the agent reply to ${name}.`
              : 'Approve this contact to enable replies.'}
          </span>
          <Switch
            labelledBy={label}
            describedBy={`${label}-hint`}
            checked={contact.aiEnabled && contact.status === 'approved'}
            disabled={disabled || contact.status !== 'approved'}
            onChange={(aiEnabled) => onChange({ aiEnabled })}
          />
        </div>
      </div>
    </Card>
  );
}
