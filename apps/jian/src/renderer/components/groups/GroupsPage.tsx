import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { groupsApi } from '../../api/groups';
import type { WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import type { WorkspaceNavigation } from '../../hooks/workspace/useWorkspaceNavigation';
import { groupsQuery } from '../../queries/groups';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import { GroupConversation } from './GroupConversation';
import { GroupSettings } from './GroupSettings';

export function GroupsPage({
  gateways,
  navigation,
}: {
  gateways: readonly WorkspaceGateway[];
  navigation: WorkspaceNavigation;
}) {
  const { place, go } = navigation;
  if (place.kind !== 'groups') return null;
  const gateway = place.gatewayId
    ? gateways.find(({ connection }) => connection.id === place.gatewayId)
    : gateways.find(({ canCreate }) => canCreate);
  if (!gateway)
    return (
      <Page title="Groups">
        <EmptyState
          placement="page"
          icon={UsersRound}
          title="No gateway connected"
          description="Connect a gateway to use groups."
        />
      </Page>
    );
  const gatewayId = gateway.connection.id;
  if (place.groupId) {
    return (
      <GroupConversation
        gatewayId={gatewayId}
        groupId={place.groupId}
        agents={gateway.agents}
        onBack={() => go({ kind: 'groups', gatewayId }, place)}
      />
    );
  }

  return (
    <GroupDirectory
      gateway={gateway}
      gateways={gateways}
      navigation={navigation}
      creating={Boolean(place.creating)}
    />
  );
}

function GroupDirectory({
  gateway,
  gateways,
  navigation: { go, place },
  creating,
}: {
  gateway: WorkspaceGateway;
  gateways: readonly WorkspaceGateway[];
  navigation: WorkspaceNavigation;
  creating: boolean;
}) {
  const gatewayId = gateway.connection.id;
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const options = groupsQuery(gatewayId);
  const list = useQuery(options);
  const create = useMutation({
    mutationFn: (body: { name: string; agentIds: string[] }) => groupsApi.create(gatewayId, body),
    onSuccess: (group) => {
      void client.invalidateQueries({ queryKey: options.queryKey });
      go({ kind: 'groups', gatewayId, groupId: group.id }, place);
    },
  });
  const visible = (list.data?.groups ?? []).filter(({ name }) =>
    name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <Page
      title="Groups"
      toolbar={
        <>
          <SearchField
            label="Search groups"
            className="min-w-32 flex-1"
            value={search}
            onChange={setSearch}
          />
          {gateways.length > 1 ? (
            <div className="w-40 max-w-full shrink-0">
              <Select
                look="field"
                compact
                label="Gateway"
                options={gateways.map(({ connection }) => ({
                  value: connection.id,
                  label: connection.name,
                }))}
                value={gatewayId}
                onChange={(id) => go({ kind: 'groups', gatewayId: id })}
              />
            </div>
          ) : null}
          <Button
            type="button"
            size="field"
            disabled={!gateway.canCreate || gateway.agents.length === 0}
            onClick={() => go({ kind: 'groups', gatewayId, creating: true })}
          >
            <Plus size={14} aria-hidden="true" />
            New group
          </Button>
        </>
      }
    >
      {list.isPending ? <Card role="status">Loading groups…</Card> : null}
      {list.error ? (
        <Card role="alert">
          <p>{list.error.message}</p>
          <Button size="sm" type="button" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </Card>
      ) : null}
      {list.isSuccess && !visible.length ? (
        search.trim() ? (
          <NoMatches searchOnly title="No matching groups" onClear={() => setSearch('')} />
        ) : (
          <EmptyState
            placement="page"
            icon={UsersRound}
            title="No groups yet"
            description={
              gateway.agents.length
                ? 'Create a group to bring agents into the same conversation.'
                : 'Create an agent first, then add it to a group.'
            }
          />
        )
      ) : null}
      {visible.length ? (
        <Card padding="none" className="divide-y divide-glass-edge">
          {visible.map(({ id, name, agentIds }) => (
            <button
              key={id}
              type="button"
              onClick={() => go({ kind: 'groups', gatewayId, groupId: id })}
              className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              <UsersRound size={16} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
              <span className="shrink-0 text-muted">
                {agentIds.length} {agentIds.length === 1 ? 'agent' : 'agents'}
              </span>
            </button>
          ))}
        </Card>
      ) : null}
      {creating ? (
        <GroupSettings
          agents={gateway.agents}
          busy={create.isPending}
          error={create.error?.message}
          onSave={(name, agentIds) => create.mutate({ name, agentIds })}
          onClose={() => go({ kind: 'groups', gatewayId })}
        />
      ) : null}
    </Page>
  );
}
