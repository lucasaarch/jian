import type { AgentSummary, ScheduleView } from '@jian/protocol';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useScheduleActions, useSchedules } from '../../hooks/useSchedules';
import { sentence } from '../../lib/format';
import { isOver, nextOf, timeOf } from '../../lib/schedules';
import { ActionMenu } from '../ActionMenu';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { Switch } from '../Switch';
import { Empty, Row, Rows, RowTitle, Trouble } from './parts';
import { ScheduleDialog } from './ScheduleDialog';

/** What an agent does at its time, with nobody asking then. */
export function SchedulesPage({
  gatewayUrl,
  agent,
  onBack,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onBack: () => void;
}) {
  const { data: schedules, error, refetch } = useSchedules(gatewayUrl, agent.id);
  const { create, update, remove } = useScheduleActions(gatewayUrl, agent.id);
  // The schedule stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<ScheduleView | null>(null);
  const [asking, setAsking] = useState<'write' | 'remove' | null>(null);
  const ask = (schedule: ScheduleView | null, what: 'write' | 'remove') => {
    setChosen(schedule);
    setAsking(what);
  };
  const onOpenChange = (open: boolean) => {
    if (!open) setAsking(null);
  };
  const onSuccess = () => setAsking(null);

  return (
    <Page
      title="Schedules"
      intro={`What ${agent.name} does at its time, while Jian is open.`}
      outer={{ label: agent.name, onGo: onBack }}
      actions={
        <Button type="button" size="sm" onClick={() => ask(null, 'write')}>
          <Plus size={14} aria-hidden="true" /> New schedule
        </Button>
      }
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {schedules && schedules.length > 0 ? (
        <Rows label="Schedules">
          {schedules.map((schedule) => {
            const { id, name, enabled, lastError } = schedule;
            const turning = update.isPending && update.variables.id === id;
            return (
              <Row
                key={id}
                title={<RowTitle onOpen={() => ask(schedule, 'write')}>{name}</RowTitle>}
                note={
                  <>
                    <p>{[timeOf(schedule), nextOf(schedule)].filter(Boolean).join('. ')}</p>
                    {lastError ? <p className="text-bad">{sentence(lastError)}</p> : null}
                  </>
                }
              >
                <Switch
                  label={name}
                  // While it is being kept it is as it was asked for.
                  checked={turning ? (update.variables.enabled ?? enabled) : enabled}
                  disabled={isOver(schedule)}
                  onChange={(on) => update.mutate({ id, enabled: on })}
                />
                <div className="-mr-2">
                  <ActionMenu
                    label={`More about ${name}`}
                    actions={[
                      { label: 'Edit', icon: Pencil, onSelect: () => ask(schedule, 'write') },
                      {
                        label: 'Delete',
                        icon: Trash2,
                        danger: true,
                        onSelect: () => ask(schedule, 'remove'),
                      },
                    ]}
                  />
                </div>
              </Row>
            );
          })}
        </Rows>
      ) : schedules ? (
        <Empty>
          Nothing yet. Make one for what should happen at a certain time, or again and again.
        </Empty>
      ) : null}
      <ScheduleDialog
        open={asking === 'write'}
        schedule={chosen}
        busy={create.isPending || update.isPending}
        onCreate={(made) => create.mutate(made, { onSuccess })}
        onUpdate={(change) => update.mutate(change, { onSuccess })}
        onOpenChange={onOpenChange}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Delete ${chosen?.name ?? ''}?`}
        text="It does not run again. What it did is kept."
        action="Delete"
        busy={remove.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (chosen) remove.mutate(chosen.id, { onSuccess });
        }}
      />
    </Page>
  );
}
