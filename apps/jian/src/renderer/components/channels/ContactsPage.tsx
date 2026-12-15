import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Contact, type ContactChanges, channelsApi } from '../../api/channels';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { channelsQuery, contactsQuery } from '../../queries/channels';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import { ChannelToggle } from './ChannelToggle';
import { ContactHistory } from './ContactHistory';
import { channelLabel, channelTypeLabels } from './channelLabels';

const statuses = [
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'blocked', label: 'Blocked' },
] as const;

export function ContactsPage({ agent }: { agent: WorkspaceAgent }) {
  const { gatewayId, id: agentId } = agent;
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [channelType, setChannelType] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [history, setHistory] = useState<Contact>();
  const options = contactsQuery(gatewayId, agentId);
  const list = useQuery(options);
  const channels = useQuery(channelsQuery(gatewayId, agentId));
  const update = useMutation({
    mutationFn: ({ contactId, changes }: { contactId: string; changes: ContactChanges }) =>
      channelsApi.updateContact(gatewayId, agentId, contactId, changes),
    onSuccess: (next) =>
      client.setQueryData(options.queryKey, (previous) =>
        previous?.map((contact) => (contact.id === next.id ? next : contact)),
      ),
  });
  const term = search.trim().toLowerCase();
  const matching = list.data?.filter(
    ({ address, title, channelId, status }) =>
      (statusFilter === 'all' || status === statusFilter) &&
      (channelType === 'all' ||
        channels.data?.some(
          (channel) => channel.id === channelId && channel.type === channelType,
        )) &&
      [address, title].some((value) => value?.toLowerCase().includes(term)),
  );
  if (history?.conversationId) {
    return (
      <ContactHistory
        agent={agent}
        contact={history}
        conversationId={history.conversationId}
        onBack={() => setHistory(undefined)}
      />
    );
  }
  return (
    <Page
      title="Contacts"
      toolbar={
        <>
          <SearchField
            label="Search contacts"
            className="min-w-32 flex-1"
            value={search}
            onChange={setSearch}
          />
          <Select
            label="Channel type"
            options={[
              { value: 'all', label: 'All channels' },
              ...Object.entries(channelTypeLabels).map(([value, label]) => ({ value, label })),
            ]}
            value={channelType}
            onChange={setChannelType}
          />
          <Select
            label="Contact status"
            options={[{ value: 'all', label: 'All statuses' }, ...statuses]}
            value={statusFilter}
            onChange={setStatusFilter}
          />
        </>
      }
    >
      {list.isPending ? <Card role="status">Loading contacts…</Card> : null}
      {list.error ? (
        <Card role="alert">
          <p>{list.error.message}</p>
          <Button type="button" size="sm" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </Card>
      ) : null}
      {update.error ? <Card role="alert">{update.error.message}</Card> : null}
      {matching?.length === 0 ? (
        <Card>
          {search || channelType !== 'all' || statusFilter !== 'all'
            ? 'No contacts match.'
            : 'No contacts yet.'}
        </Card>
      ) : null}
      {matching?.map((contact) => {
        const channel = channels.data?.find(({ id }) => id === contact.channelId);
        const name = contact.title || contact.address;
        const change = (changes: ContactChanges) =>
          update.mutate({ contactId: contact.id, changes });
        return (
          <Card key={contact.id} as="section" aria-label={name} className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="wrap-anywhere font-medium">{name}</h2>
                <p className="wrap-anywhere text-sm text-muted">
                  {[
                    contact.title ? contact.address : null,
                    channel ? channelLabel(channel) : null,
                    contact.scope === 'group' ? 'Group' : 'Direct',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Select
                label={`Access for ${name}`}
                options={statuses}
                value={contact.status}
                disabled={update.isPending}
                onChange={(value) => {
                  const status = statuses.find((entry) => entry.value === value)?.value;
                  if (status) change({ status });
                }}
              />
            </div>
            <ChannelToggle
              label="AI replies"
              description="Let the agent reply to this contact."
              checked={contact.aiEnabled}
              disabled={update.isPending || contact.status !== 'approved'}
              onChange={(aiEnabled) => change({ aiEnabled })}
            />
            {contact.conversationId ? (
              <Button
                type="button"
                size="field"
                className="w-fit"
                onClick={() => setHistory(contact)}
              >
                View conversation
              </Button>
            ) : null}
          </Card>
        );
      })}
    </Page>
  );
}
