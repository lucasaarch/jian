import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ContactRound } from 'lucide-react';
import { useState } from 'react';
import { type ContactChanges, channelsApi } from '../../api/channels';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { channelsQuery, contactsQuery } from '../../queries/channels';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import { ContactCard, statuses } from './ContactCard';
import { ContactLinkDialog } from './ContactLinkDialog';
import { channelLabel, channelOptions, channelTypeLabel } from './channelLabels';
import { type ContactEntry, compareContacts, contactName, contactSource } from './contactLabels';

export function ContactsPage({
  agent,
  onOpenConversation,
}: {
  agent: WorkspaceAgent;
  onOpenConversation: (id: string) => void;
}) {
  const { gatewayId, id: agentId } = agent;
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [channelType, setChannelType] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [link, setLink] = useState<{
    entry: ContactEntry;
    peer?: ContactEntry;
    candidates: ContactEntry[];
  }>();
  const options = contactsQuery(gatewayId, agentId);
  const list = useQuery({ ...options, refetchInterval: 5000 });
  const channels = useQuery(channelsQuery(gatewayId, agentId));
  const update = useMutation({
    mutationFn: ({ contactId, changes }: { contactId: string; changes: ContactChanges }) =>
      channelsApi.updateContact(gatewayId, agentId, contactId, changes),
    onSuccess: (next, { changes }) => {
      if (changes.linkTo !== undefined)
        return client.invalidateQueries({ queryKey: options.queryKey });
      client.setQueryData(options.queryKey, (previous) =>
        previous?.map((contact) => (contact.id === next.id ? next : contact)),
      );
    },
  });
  const term = search.trim().toLowerCase();
  const byId = new Map(
    channels.data?.filter(({ type }) => channelTypeLabel(type)).map((item) => [item.id, item]),
  );
  const contacts =
    list.data
      ?.flatMap((contact) => {
        const channel = byId.get(contact.channelId);
        return channel ? [{ contact, channel }] : [];
      })
      .sort(compareContacts) ?? [];
  const available = contacts.filter(
    ({ contact }) => contact.scope === 'direct' && !contact.personId,
  );
  const candidates = {
    telegram: available.filter(({ channel }) => channel.type === 'whatsapp'),
    whatsapp: available.filter(({ channel }) => channel.type === 'telegram'),
  };
  const linked = new Map<string, ContactEntry[]>();
  for (const entry of contacts) {
    const id = entry.contact.personId;
    if (id) linked.set(id, [...(linked.get(id) ?? []), entry]);
  }
  const matching = contacts.filter((entry) => {
    const { contact, channel } = entry;
    return (
      (statusFilter === 'all' || contact.status === statusFilter) &&
      (channelType === 'all' || channel.type === channelType) &&
      [contact.address, contactName(contact), contactSource(entry), channelLabel(channel)].some(
        (value) => value.toLowerCase().includes(term),
      )
    );
  });
  return (
    <Page
      title="Contacts"
      toolbar={
        <div className="@container w-full min-w-0">
          <div className="grid grid-cols-2 gap-2 @min-[30rem]:grid-cols-[minmax(0,1fr)_10rem_10rem]">
            <SearchField
              label="Search contacts"
              className="col-span-2 @min-[30rem]:col-span-1"
              value={search}
              onChange={setSearch}
            />
            <Select
              label="Channel type"
              look="field"
              compact
              options={[{ value: 'all', label: 'All channels' }, ...channelOptions]}
              value={channelType}
              onChange={setChannelType}
            />
            <Select
              label="Contact status"
              look="field"
              compact
              options={[{ value: 'all', label: 'All statuses' }, ...statuses]}
              value={statusFilter}
              onChange={setStatusFilter}
            />
          </div>
        </div>
      }
    >
      {list.isPending || channels.isPending ? <Card role="status">Loading contacts…</Card> : null}
      {list.error || channels.error ? (
        <Card role="alert">
          <p>{(list.error ?? channels.error)?.message}</p>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              if (list.error) void list.refetch();
              if (channels.error) void channels.refetch();
            }}
          >
            Try again
          </Button>
        </Card>
      ) : null}
      {update.error && !link ? <Card role="alert">{update.error.message}</Card> : null}
      {list.isSuccess && channels.isSuccess && matching.length === 0 ? (
        contacts.length ? (
          <NoMatches
            title="No matching contacts"
            onClear={() => {
              setSearch('');
              setChannelType('all');
              setStatusFilter('all');
            }}
          />
        ) : (
          <EmptyState
            placement="page"
            icon={ContactRound}
            title="No contacts yet"
            description="People and groups appear here when they message this agent through a connected channel."
          />
        )
      ) : null}
      {matching.length ? (
        <div className="grid min-w-0 gap-3">
          {matching.map((entry) => {
            const { contact, channel } = entry;
            const peer = contact.personId
              ? linked.get(contact.personId)?.find((item) => item.contact.id !== contact.id)
              : undefined;
            const choices =
              channel.type === 'telegram' || channel.type === 'whatsapp'
                ? candidates[channel.type]
                : [];
            return (
              <ContactCard
                key={contact.id}
                entry={entry}
                agent={agent}
                peer={peer}
                disabled={update.isPending}
                onHistory={() => {
                  if (contact.conversationId) onOpenConversation(contact.conversationId);
                }}
                onChange={(changes) => update.mutate({ contactId: contact.id, changes })}
                onLink={
                  contact.scope === 'direct' && (contact.personId || choices.length)
                    ? () => setLink({ entry, peer, candidates: choices })
                    : undefined
                }
              />
            );
          })}
        </div>
      ) : null}
      {link ? (
        <ContactLinkDialog
          {...link}
          onClose={() => {
            setLink(undefined);
            update.reset();
          }}
          onSave={(linkTo) =>
            update.mutateAsync({ contactId: link.entry.contact.id, changes: { linkTo } })
          }
        />
      ) : null}
    </Page>
  );
}
