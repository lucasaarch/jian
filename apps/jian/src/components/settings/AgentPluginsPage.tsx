import type { AgentConnectorView, AgentSummary } from '@jian/protocol';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useAgentPlugins, usePluginTools } from '../../hooks/usePlugins';
import { Button } from '../Button';
import { Page } from '../Page';
import { PluginMark } from '../plugins/PluginMark';
import { McpToolsDialog } from './McpToolsDialog';
import { Group, Trouble } from './parts';
import { SkillRow } from './SkillRow';

/** The connector accounts an agent can switch on or off, and the tools it gets from them. */
export function AgentPluginsPage({
  gatewayUrl,
  agent,
  onBack,
  onManage,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onBack: () => void;
  onManage: () => void;
}) {
  const { data: accounts, error, refetch, set, saveTools } = useAgentPlugins(gatewayUrl, agent.id);
  const [chosen, setChosen] = useState<AgentConnectorView | null>(null);
  const [choosing, setChoosing] = useState(false);
  const offered = usePluginTools(gatewayUrl, agent.id, choosing ? (chosen?.id ?? null) : null);
  const everyone = accounts?.filter(({ scope }) => scope.type === 'shared') ?? [];
  const own = accounts?.filter(({ scope }) => scope.type === 'agents') ?? [];

  const row = (account: AgentConnectorView) => {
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
            {instead ? <p>{`${agent.name} uses its own ${instead.name} account.`}</p> : null}
            {account.tools ? <p>Only {account.tools.join(', ')}</p> : null}
          </>
        }
        actions={[
          {
            label: 'Choose tools',
            icon: SlidersHorizontal,
            onSelect: () => {
              setChosen(account);
              setChoosing(true);
            },
          },
        ]}
        onSwitch={(enabled) => set.mutate({ id: account.id, enabled })}
      />
    );
  };

  return (
    <Page
      title="Plugins"
      intro={`Choose the connected accounts and tools ${agent.name} can use.`}
      outer={{ label: agent.name, onGo: onBack }}
      actions={
        <Button type="button" size="sm" onClick={onManage}>
          Manage plugins
        </Button>
      }
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {accounts && !error ? (
        <>
          <Group title="Every agent" note="Installed under Customize, Plugins.">
            {everyone.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted">No shared accounts.</p>
            ) : null}
            {everyone.map(row)}
          </Group>
          {own.length > 0 ? (
            <Group title={agent.name} note={`Accounts only ${agent.name} can use.`}>
              {own.map(row)}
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
}
