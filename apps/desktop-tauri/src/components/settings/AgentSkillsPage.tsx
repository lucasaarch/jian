import type { AgentSkillView, AgentSummary } from '@jian/protocol';
import { messageOf } from '../../hooks/threadKeys';
import { useAgentSkills } from '../../hooks/useSkills';
import { Button } from '../Button';
import { Page } from '../Page';
import { Switch } from '../Switch';
import { Empty, Group, Row, Trouble } from './parts';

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
  const own = skills?.filter(({ origin }) => origin.kind !== 'builtin') ?? [];
  const builtin = skills?.filter(({ origin }) => origin.kind === 'builtin') ?? [];

  const row = ({ name, description, enabled }: AgentSkillView) => {
    const turning = set.isPending && set.variables.name === name;
    return (
      <Row key={name} title={name} note={<p className="line-clamp-2">{description}</p>}>
        <Switch
          label={name}
          // While it is being kept it is as it was asked for.
          checked={turning ? set.variables.enabled : enabled}
          onChange={(on) => set.mutate({ name, enabled: on })}
        />
      </Row>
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
    </Page>
  );
}
