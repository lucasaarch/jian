import type { AgentSkillView, AgentSummary } from '@jian/protocol';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useAgentSkills, useSkill } from '../../hooks/useSkills';
import { Button } from '../Button';
import { Page } from '../Page';
import { Empty, Group, Trouble } from './parts';
import { SkillReader } from './SkillReader';
import { SkillRow } from './SkillRow';

/** Which of the skills there are one agent uses. */
export function AgentSkillsPage({
  gatewayUrl,
  agent,
  onBack,
  onManage,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onBack: () => void;
  /** Leads to all of them, where they are made. */
  onManage: () => void;
}) {
  const { data: skills, error, refetch, set } = useAgentSkills(gatewayUrl, agent.id);
  // The skill stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const read = useSkill(gatewayUrl, chosen);
  const own = skills?.filter(({ origin }) => origin.kind !== 'builtin') ?? [];
  const builtin = skills?.filter(({ origin }) => origin.kind === 'builtin') ?? [];

  const row = ({ name, enabled, available }: AgentSkillView) => {
    const turning = set.isPending && set.variables.name === name;
    return (
      <SkillRow
        key={name}
        name={name}
        // While it is being kept it is as it was asked for.
        on={turning ? set.variables.enabled : enabled}
        off={available ? undefined : 'It is off in Settings, under Skills.'}
        onRead={() => {
          setChosen(name);
          setReading(true);
        }}
        onSwitch={(on) => set.mutate({ name, enabled: on })}
      />
    );
  };

  return (
    <Page
      title="Skills"
      intro={`What ${agent.name} may read when a task calls for it.`}
      outer={{ label: agent.name, onGo: onBack }}
      actions={
        <Button type="button" size="sm" onClick={onManage}>
          Manage skills
        </Button>
      }
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {skills && own.length === 0 ? (
        <Empty>There are none of your own yet. Make one under Manage skills.</Empty>
      ) : null}
      {own.length > 0 ? <Group title="Yours">{own.map(row)}</Group> : null}
      {builtin.length > 0 ? <Group title="Built in">{builtin.map(row)}</Group> : null}
      <SkillReader
        open={reading}
        skill={read.data}
        trouble={read.error ? messageOf(read.error) : undefined}
        onOpenChange={setReading}
      />
    </Page>
  );
}
