import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus } from 'lucide-react';
import { useState } from 'react';
import { type ScheduleInput, schedulesApi } from '../../api/schedules';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { schedulesQuery } from '../../queries/schedules';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { ScheduleDetail, showScheduleTime } from './ScheduleDetail';
import { ScheduleForm } from './ScheduleForm';

export function SchedulesPage({ agent }: { agent: WorkspaceAgent }) {
  const { gatewayId, id: agentId } = agent;
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<string>();
  const options = schedulesQuery(gatewayId, agentId);
  const list = useQuery(options);
  const create = useMutation({
    mutationFn: (input: ScheduleInput) => schedulesApi.create(gatewayId, agentId, input),
    onSuccess: (schedule) => {
      void client.invalidateQueries({ queryKey: options.queryKey });
      setSelected(schedule.id);
      setAdding(false);
    },
  });
  if (selected)
    return (
      <ScheduleDetail agent={agent} scheduleId={selected} onBack={() => setSelected(undefined)} />
    );
  if (adding) {
    return (
      <Page title="New schedule" outer={{ label: 'Schedules', onGo: () => setAdding(false) }}>
        <ScheduleForm
          agent={agent}
          pending={create.isPending}
          error={create.error?.message}
          onSave={(input) => create.mutate(input)}
        />
      </Page>
    );
  }
  const matching = list.data?.filter(({ name }) =>
    name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <Page
      title="Schedules"
      toolbar={
        <>
          <SearchField
            label="Search schedules"
            className="min-w-32 flex-1"
            value={search}
            onChange={setSearch}
          />
          <Button type="button" size="field" onClick={() => setAdding(true)}>
            <Plus size={14} aria-hidden="true" />
            New schedule
          </Button>
        </>
      }
    >
      {list.isPending ? <Card role="status">Loading schedules…</Card> : null}
      {list.error ? (
        <Card role="alert">
          <p>{list.error.message}</p>
          <Button size="sm" type="button" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </Card>
      ) : null}
      {list.isSuccess && matching?.length === 0 ? (
        search.trim() ? (
          <NoMatches searchOnly title="No matching schedules" onClear={() => setSearch('')} />
        ) : (
          <EmptyState
            placement="page"
            icon={CalendarClock}
            title="No schedules yet"
            description="Create a schedule to run a task once or on a recurring basis."
          />
        )
      ) : null}
      {matching?.length ? (
        <Card className="divide-y divide-glass-edge" padding="none">
          {matching.map(({ id, name, enabled, nextRunAt }) => (
            <button
              type="button"
              key={id}
              onClick={() => setSelected(id)}
              className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
              <span className="text-sm text-muted">
                {enabled ? showScheduleTime(nextRunAt) : 'Paused'}
              </span>
            </button>
          ))}
        </Card>
      ) : null}
    </Page>
  );
}
