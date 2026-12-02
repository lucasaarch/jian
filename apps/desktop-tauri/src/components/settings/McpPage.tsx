import type { AgentSummary, GatewayMode } from '@jian/protocol';
import { Plus } from 'lucide-react';
import { messageOf } from '../../hooks/threadKeys';
import { useMcpServers } from '../../hooks/useMcp';
import { whoGets } from '../../lib/mcp';
import { Button } from '../Button';
import { Page } from '../Page';
import { McpFlow } from './McpFlow';
import { McpRow } from './McpRow';
import { Empty, Group, Trouble } from './parts';

/** The MCP servers agents get tools from: for every agent of the workspace, or for some. */
export function McpPage({
  gatewayUrl,
  mode,
  agents,
}: {
  gatewayUrl: string;
  mode: GatewayMode;
  agents: AgentSummary[];
}) {
  const { data: servers, error, refetch } = useMcpServers(gatewayUrl);

  return (
    <McpFlow
      gatewayUrl={gatewayUrl}
      agents={agents}
      // A program is run on the computer the gateway is on: only the one of the app is that.
      stdio={mode === 'local'}
    >
      {(flow) => (
        <Page
          title="MCP"
          intro="Servers that give agents more tools. One for every agent is used by all of them, unless an agent has one of its own with the same name."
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
              {servers.map((server) => {
                const replaced = servers.filter(({ id }) => server.overrides.includes(id));
                return (
                  <McpRow
                    key={server.id}
                    name={server.name}
                    who={whoGets(server.scope, agents)}
                    replaces={
                      replaced.length > 0
                        ? `Takes the place of ${replaced.map(({ name }) => name).join(', ')} for these agents.`
                        : undefined
                    }
                    actions={flow.actionsOf(server)}
                  />
                );
              })}
            </Group>
          ) : null}
        </Page>
      )}
    </McpFlow>
  );
}
