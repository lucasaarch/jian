import type { AgentSkillView, AgentSummary } from '@jian/protocol';
import { messageOf } from '../../hooks/threadKeys';
import { useAgentPluginSkills } from '../../hooks/useMarketplaces';
import { useAgentSkills } from '../../hooks/useSkills';
import { pluginSkillPlace } from '../../lib/places';
import { Button } from '../Button';
import { Page } from '../Page';
import { Empty, Group, Trouble } from './parts';
import { SkillRow } from './SkillRow';

/** Which of the skills there are one agent uses. */
export function AgentSkillsPage({
  gatewayUrl,
  agent,
  onBack,
  onManage,
  onOpenSkill,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onBack: () => void;
  /** Leads to all of them, where they are made. */
  onManage: () => void;
  onOpenSkill: (name: string) => void;
}) {
  const { data: skills, error, refetch, set } = useAgentSkills(gatewayUrl, agent.id);
  const plugins = useAgentPluginSkills(gatewayUrl, agent.id);
  const library = skills?.filter(({ origin }) => origin.kind !== 'builtin') ?? [];
  const builtin = skills?.filter(({ origin }) => origin.kind === 'builtin') ?? [];

  const row = ({ name, enabled, available, origin }: AgentSkillView) => {
    const turning = set.isPending && set.variables.name === name;
    const locked = origin.kind === 'builtin';
    return (
      <SkillRow
        key={name}
        name={name}
        // While it is being kept it is as it was asked for.
        on={locked || (turning ? set.variables.enabled : enabled)}
        off={locked || available ? undefined : 'It is off in Customize, under Skills.'}
        onRead={() => onOpenSkill(name)}
        onSwitch={locked ? undefined : (on) => set.mutate({ name, enabled: on })}
      />
    );
  };

  return (
    <Page
      title="Skills"
      intro={`Choose which workspace skills ${agent.name} may read when a task calls for them.`}
      outer={{ label: agent.name, onGo: onBack }}
      actions={
        <Button type="button" size="sm" onClick={onManage}>
          Manage skills
        </Button>
      }
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {plugins.error ? (
        <Trouble error={messageOf(plugins.error)} onRetry={() => void plugins.refetch()} />
      ) : null}
      {skills && library.length === 0 && !plugins.data?.items.length ? (
        <Empty>There are no workspace skills yet. Add one under Manage skills.</Empty>
      ) : null}
      {library.length > 0 ? <Group title="Workspace">{library.map(row)}</Group> : null}
      {builtin.length > 0 ? <Group title="Built in">{builtin.map(row)}</Group> : null}
      {plugins.data?.items.length ? (
        <Group title="Plugin skills">
          {plugins.data.items.map(({ installId, skill, name, enabled, description }) => {
            const place = pluginSkillPlace(installId, skill);
            const pending = plugins.set.isPending ? plugins.set.variables : undefined;
            return (
              <SkillRow
                key={place}
                name={name}
                on={
                  pending?.installId === installId && pending.skill === skill
                    ? pending.enabled
                    : enabled
                }
                note={description}
                onRead={() => onOpenSkill(place)}
                onSwitch={(next) => plugins.set.mutate({ installId, skill, enabled: next })}
              />
            );
          })}
        </Group>
      ) : null}
    </Page>
  );
}
