import type { GatewayMode } from '@jian/protocol';
import { Plus } from 'lucide-react';
import { messageOf } from '../../hooks/threadKeys';
import { useMcpServers } from '../../hooks/useMcp';
import { Button } from '../Button';
import { Page } from '../Page';
import { McpFlow } from './McpFlow';
import { McpRow } from './McpRow';
import { Empty, Group, Trouble } from './parts';

/** The MCP servers of the workspace. Each agent switches them on or off on its own page. */
export function McpPage({ gatewayUrl, mode }: { gatewayUrl: string; mode: GatewayMode }) {
  const { data, error, refetch } = useMcpServers(gatewayUrl);
  // The ones that are an agent's own are listed on its page.
  const servers = data?.filter(({ scope }) => scope.type === 'shared');

  return (
    <McpFlow
      gatewayUrl={gatewayUrl}
      // A program is run on the computer the gateway is on: only the one of the app is that.
      stdio={mode === 'local'}
    >
      {(flow) => (
        <Page
          title="MCP"
          intro="Servers that give agents more tools. Each agent switches them on or off, and chooses their tools, on its own page."
          actions={
            <Button type="button" size="sm" onClick={() => flow.add()}>
              <Plus size={14} aria-hidden="true" /> Add a server
            </Button>
          }
        >
          {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
          {servers?.length === 0 ? (
            <Empty>No server yet. Add one to give agents more tools.</Empty>
          ) : null}
          {servers && servers.length > 0 ? (
            <Group title="Servers">
              {servers.map((server) => (
                <McpRow key={server.id} name={server.name} actions={flow.actionsOf(server)} />
              ))}
            </Group>
          ) : null}
        </Page>
      )}
    </McpFlow>
  );
}
