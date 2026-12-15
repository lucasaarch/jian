import { useQueries } from '@tanstack/react-query';
import { Plus, UsersRound } from 'lucide-react';
import type { WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import type { WorkspaceNavigation } from '../../hooks/workspace/useWorkspaceNavigation';
import { groupsQuery } from '../../queries/groups';
import { SidebarGroup } from '../sidebar/SidebarGroup';
import { SidebarItem } from '../sidebar/SidebarItem';

export function GroupsSidebar({
  gateways,
  navigation: { place, go },
}: {
  gateways: readonly WorkspaceGateway[];
  navigation: WorkspaceNavigation;
}) {
  const connected = gateways.filter(({ canCreate }) => canCreate);
  const results = useQueries({
    queries: connected.map(({ connection }) => groupsQuery(connection.id)),
  });
  const preferredGateway = place.kind === 'groups' ? place.gatewayId : undefined;
  const available = connected.some(({ connection }) => connection.id === preferredGateway);
  return (
    <SidebarGroup
      title="Groups"
      className="pt-2"
      action={{
        icon: Plus,
        label: 'New group',
        disabled: connected.length === 0,
        onClick: () =>
          go({
            kind: 'groups',
            gatewayId: available ? preferredGateway : connected[0]?.connection.id,
            creating: true,
          }),
      }}
    >
      {connected.flatMap(({ connection }, index) =>
        (results[index]?.data?.groups ?? []).map((group) => (
          <SidebarItem
            key={JSON.stringify([connection.id, group.id])}
            icon={UsersRound}
            current={
              place.kind === 'groups' &&
              place.groupId === group.id &&
              place.gatewayId === connection.id
            }
            onClick={() => go({ kind: 'groups', gatewayId: connection.id, groupId: group.id })}
          >
            <span className="truncate">{group.name}</span>
          </SidebarItem>
        )),
      )}
    </SidebarGroup>
  );
}
