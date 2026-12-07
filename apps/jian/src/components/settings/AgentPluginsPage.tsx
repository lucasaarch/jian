import type { AgentConnectorView, AgentSummary } from '@jian/protocol';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useAgentPluginSkills } from '../../hooks/useMarketplaces';
import { useAgentPlugins, usePluginTools } from '../../hooks/usePlugins';
import type { MenuAction } from '../ActionMenu';
import { Button } from '../Button';
import { Page } from '../Page';
import { PluginMark } from '../plugins/PluginMark';
import { McpFlow } from './McpFlow';
import { McpToolsDialog } from './McpToolsDialog';
import { Group, Trouble } from './parts';
import { SkillRow } from './SkillRow';

/**
 * Which plugins one agent gets, native ones and MCP servers, and which of their tools. Installed
 * ones are on for every agent until switched off here; they are installed under Customize.
 */
export function AgentPluginsPage({
  gatewayUrl,
  agent,
  onBack,
  onManage,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onBack: () => void;
  /** Leads to all of them, where they are installed. */
  onManage: () => void;
}) {
  // The gateway lists what reaches this agent: an account made for other agents only is not here.
  const { data: accounts, error, refetch, set, saveTools } = useAgentPlugins(gatewayUrl, agent.id);
  // The account stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<AgentConnectorView | null>(null);
  const [choosing, setChoosing] = useState(false);
  const offered = usePluginTools(gatewayUrl, agent.id, choosing ? (chosen?.id ?? null) : null);
  const pluginSkills = useAgentPluginSkills(gatewayUrl, agent.id);
  const everyone = accounts?.filter(({ scope }) => scope.type === 'shared') ?? [];
  const own = accounts?.filter(({ scope }) => scope.type === 'agents') ?? [];

  const chooseTools = (account: AgentConnectorView): MenuAction => ({
    label: 'Choose tools',
    icon: SlidersHorizontal,
    onSelect: () => {
      setChosen(account);
      setChoosing(true);
    },
  });

  return (
    <McpFlow gatewayUrl={gatewayUrl}>
      {(flow) => {
        const row = (account: AgentConnectorView, actions: MenuAction[]) => {
          const turning = set.isPending && set.variables.id === account.id;
          const instead = accounts?.find(({ id }) => id === account.replacedBy);
          return (
            <SkillRow
              key={account.id}
              icon={<PluginMark id={account.plugin} size={16} />}
              name={account.name}
              on={turning ? set.variables.enabled : account.enabled}
              note={
                <>
                  {instead ? (
                    <p>{`Not used by ${agent.name}: its own ${instead.name} is used instead.`}</p>
                  ) : null}
                  {account.tools ? <p>Only {account.tools.join(', ')}</p> : null}
                </>
              }
              actions={actions}
              onSwitch={(enabled) => set.mutate({ id: account.id, enabled })}
            />
          );
        };
        return (
          <Page
            title="Plugins"
            intro={`What ${agent.name} can use. An installed plugin is on for every agent: turn it off here, or choose which of its tools ${agent.name} gets.`}
            outer={{ label: agent.name, onGo: onBack }}
            actions={
              <Button type="button" size="sm" onClick={onManage}>
                Manage plugins
              </Button>
            }
          >
            {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
            {pluginSkills.error ? (
              <Trouble
                error={messageOf(pluginSkills.error)}
                onRetry={() => void pluginSkills.refetch()}
              />
            ) : null}
            {accounts && !error ? (
              <>
                <Group title="Every agent" note="Installed under Customize, Plugins.">
                  {everyone.length === 0 ? (
                    <p className="px-5 py-4 text-sm text-muted">Nothing is installed yet.</p>
                  ) : null}
                  {everyone.map((account) => row(account, [chooseTools(account)]))}
                </Group>
                <Group title={agent.name} note={`Servers only ${agent.name} gets.`}>
                  {own.length === 0 ? (
                    <p className="px-5 py-4 text-sm text-muted">
                      {agent.name} has none of its own.
                    </p>
                  ) : null}
                  {own.map((account) =>
                    row(
                      account,
                      // What is edited, signed in to and deleted here is an MCP server's.
                      account.plugin === 'mcp'
                        ? flow.actionsOf(account, [chooseTools(account)])
                        : [chooseTools(account)],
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
                {pluginSkills.data?.items.length ? (
                  <Group
                    title="Plugin skills"
                    note={`Skills from installed plugins available to ${agent.name}.`}
                  >
                    {pluginSkills.data.items.map((skill) => (
                      <SkillRow
                        key={`${skill.installId}:${skill.skill}`}
                        icon={<PluginMark id={skill.plugin} size={16} />}
                        name={skill.name}
                        on={
                          pluginSkills.set.isPending &&
                          pluginSkills.set.variables.installId === skill.installId &&
                          pluginSkills.set.variables.skill === skill.skill
                            ? pluginSkills.set.variables.enabled
                            : skill.enabled
                        }
                        note={<p>{skill.description}</p>}
                        actions={[]}
                        onSwitch={(enabled) =>
                          pluginSkills.set.mutate({
                            installId: skill.installId,
                            skill: skill.skill,
                            enabled,
                          })
                        }
                      />
                    ))}
                  </Group>
                ) : null}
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
