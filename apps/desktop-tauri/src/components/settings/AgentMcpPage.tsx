import type { AgentMcpServerView, AgentSummary, GatewayMode } from '@jian/protocol';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useAgentMcp, useMcpTools } from '../../hooks/useMcp';
import type { MenuAction } from '../ActionMenu';
import { Page } from '../Page';
import { McpFlow } from './McpFlow';
import { McpIcon } from './McpRow';
import { McpToolsDialog } from './McpToolsDialog';
import { Group, Trouble } from './parts';
import { SkillRow } from './SkillRow';

/** Which MCP servers one agent gets, and which of their tools. The workspace's are not edited here. */
export function AgentMcpPage({
  gatewayUrl,
  mode,
  agent,
  onBack,
}: {
  gatewayUrl: string;
  /** What the gateway is: a program may be run only on the computer of the app. */
  mode: GatewayMode;
  agent: AgentSummary;
  onBack: () => void;
}) {
  const { data: servers, error, refetch, set, saveTools } = useAgentMcp(gatewayUrl, agent.id);
  // The server stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<AgentMcpServerView | null>(null);
  const [choosing, setChoosing] = useState(false);
  const offered = useMcpTools(gatewayUrl, agent.id, choosing ? (chosen?.id ?? null) : null);
  const workspace = servers?.filter(({ scope }) => scope.type === 'shared') ?? [];
  const own = servers?.filter(({ scope }) => scope.type === 'agents') ?? [];

  const chooseTools = (server: AgentMcpServerView): MenuAction => ({
    label: 'Choose tools',
    icon: SlidersHorizontal,
    onSelect: () => {
      setChosen(server);
      setChoosing(true);
    },
  });

  return (
    <McpFlow gatewayUrl={gatewayUrl} stdio={mode === 'local'}>
      {(flow) => {
        const row = (server: AgentMcpServerView, actions: MenuAction[]) => {
          const turning = set.isPending && set.variables.id === server.id;
          const instead = servers?.find(({ id }) => id === server.replacedBy);
          return (
            <SkillRow
              key={server.id}
              icon={<McpIcon />}
              name={server.name}
              on={turning ? set.variables.enabled : server.enabled}
              note={
                <>
                  {instead ? (
                    <p>{`Not used by ${agent.name}: its own ${instead.name} is used instead.`}</p>
                  ) : null}
                  {server.tools ? <p>Only {server.tools.join(', ')}</p> : null}
                </>
              }
              actions={actions}
              onSwitch={(enabled) => set.mutate({ id: server.id, enabled })}
            />
          );
        };
        return (
          <Page
            title="MCP"
            intro={`Servers that give ${agent.name} more tools.`}
            outer={{ label: agent.name, onGo: onBack }}
          >
            {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
            {servers && !error ? (
              <>
                <Group
                  title="Workspace"
                  note="Added in Settings, under MCP. Here they are only switched on or off."
                >
                  {workspace.length === 0 ? (
                    <p className="px-5 py-4 text-sm text-muted">The workspace has no server yet.</p>
                  ) : null}
                  {workspace.map((server) => row(server, [chooseTools(server)]))}
                </Group>
                <Group title={agent.name} note={`Servers only ${agent.name} gets.`}>
                  {own.length === 0 ? (
                    <p className="px-5 py-4 text-sm text-muted">
                      {agent.name} has none of its own.
                    </p>
                  ) : null}
                  {own.map((server) =>
                    row(
                      server,
                      server.canManage
                        ? flow.actionsOf(server, [chooseTools(server)])
                        : [chooseTools(server)],
                    ),
                  )}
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
              </>
            ) : null}
            <McpToolsDialog
              open={choosing}
              server={chosen?.name ?? ''}
              agent={agent.name}
              tools={offered.data}
              chosen={chosen?.tools ?? null}
              trouble={offered.error ? messageOf(offered.error) : undefined}
              busy={saveTools.isPending}
              onSave={(tools) =>
                chosen &&
                saveTools.mutate({ id: chosen.id, tools }, { onSuccess: () => setChoosing(false) })
              }
              onOpenChange={setChoosing}
            />
          </Page>
        );
      }}
    </McpFlow>
  );
}
