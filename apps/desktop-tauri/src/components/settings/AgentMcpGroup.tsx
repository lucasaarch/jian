import type { AgentSummary, GatewayMode } from '@jian/protocol';
import { Plus } from 'lucide-react';
import { messageOf } from '../../hooks/threadKeys';
import { useMcpServers } from '../../hooks/useMcp';
import { forAgent } from '../../lib/mcp';
import { McpFlow } from './McpFlow';
import { McpRow } from './McpRow';
import { Group, Row } from './parts';

/** The MCP servers one agent gets: the workspace's and its own. An own one may take a place. */
export function AgentMcpGroup({
  gatewayUrl,
  mode,
  agent,
  agents,
}: {
  gatewayUrl: string;
  mode: GatewayMode;
  agent: AgentSummary;
  /** All of them, for who else may get a server of this one's. */
  agents: AgentSummary[];
}) {
  const { data: servers, error } = useMcpServers(gatewayUrl);

  return (
    <McpFlow gatewayUrl={gatewayUrl} agents={agents} stdio={mode === 'local'}>
      {(flow) => (
        <Group
          title="MCP"
          note={`Servers that give ${agent.name} more tools. Its own is used in the place of one for every agent with the same name.`}
        >
          {error ? (
            <p role="alert" className="px-5 py-4 text-sm text-bad">
              {messageOf(error)}
            </p>
          ) : null}
          {servers && !error && forAgent(servers, agent.id).length === 0 ? (
            <Row title="None yet" note={`${agent.name} has no MCP server.`} />
          ) : null}
          {servers
            ? forAgent(servers, agent.id).map(({ server, replacedBy, replaces }) => (
                <McpRow
                  key={server.id}
                  name={server.name}
                  who={
                    server.scope.type === 'shared'
                      ? 'Every agent'
                      : server.scope.agents.length === 1
                        ? `Only ${agent.name}`
                        : `${agent.name} and ${server.scope.agents.length - 1} more`
                  }
                  replaces={
                    replaces.length > 0
                      ? `Used in the place of ${replaces.map(({ name }) => name).join(', ')}, which is for every agent.`
                      : undefined
                  }
                  unused={
                    replacedBy
                      ? `Not used by ${agent.name}: ${replacedBy.name} is used instead.`
                      : undefined
                  }
                  actions={flow.actionsOf(server)}
                />
              ))
            : null}
          <button
            type="button"
            onClick={() => flow.add(agent)}
            className="flex h-14 items-center gap-4 px-5 text-left text-sm transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <span className="grid w-6 shrink-0 place-items-center text-muted">
              <Plus size={15} aria-hidden="true" />
            </span>
            Add one for {agent.name}
          </button>
        </Group>
      )}
    </McpFlow>
  );
}
