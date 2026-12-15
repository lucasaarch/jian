import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useState } from 'react';
import { type ScheduleInput, schedulesApi } from '../../api/schedules';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { scheduleHistoryQuery, scheduleQuery, schedulesKey } from '../../queries/schedules';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { ScheduleForm } from './ScheduleForm';

export function showScheduleTime(value?: string | null) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  );
}

export function ScheduleDetail({
  agent,
  scheduleId,
  onBack,
}: {
  agent: WorkspaceAgent;
  scheduleId: string;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const { gatewayId, id: agentId } = agent;
  const options = scheduleQuery(gatewayId, agentId, scheduleId);
  const info = useQuery(options);
  const history = useQuery(scheduleHistoryQuery(gatewayId, agentId, scheduleId));
  const [edit, setEdit] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const invalidate = () => client.invalidateQueries({ queryKey: schedulesKey(gatewayId, agentId) });
  const update = useMutation({
    mutationFn: (changes: Partial<ScheduleInput>) =>
      schedulesApi.update(gatewayId, agentId, scheduleId, changes),
    onSuccess: (next) => {
      client.setQueryData(options.queryKey, next);
      setEdit(false);
      void invalidate();
    },
  });
  const run = useMutation({
    mutationFn: () => schedulesApi.run(gatewayId, agentId, scheduleId),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: () => schedulesApi.remove(gatewayId, agentId, scheduleId),
    onSuccess: () => {
      void invalidate();
      onBack();
    },
  });
  const schedule = info.data;
  const error = update.error?.message ?? run.error?.message ?? history.error?.message;

  return (
    <Page
      title={schedule?.name ?? 'Schedule'}
      outer={{ label: 'Schedules', onGo: onBack }}
      byline={schedule ? (schedule.enabled ? 'Enabled' : 'Paused') : undefined}
      toolbar={
        schedule && !edit ? (
          <>
            <Button
              type="button"
              size="field"
              onClick={() => run.mutate()}
              disabled={run.isPending}
            >
              Run now
            </Button>
            <Button
              type="button"
              size="field"
              disabled={update.isPending}
              onClick={() => update.mutate({ enabled: !schedule.enabled })}
            >
              {schedule.enabled ? 'Pause' : 'Resume'}
            </Button>
            <Button type="button" size="field" onClick={() => setEdit(true)}>
              Edit schedule
            </Button>
            <Button
              type="button"
              size="field"
              variant="danger"
              onClick={() => {
                setRemoving(true);
                setConfirmOpen(true);
              }}
            >
              Delete schedule
            </Button>
          </>
        ) : null
      }
    >
      {info.isPending ? <Card role="status">Loading schedule…</Card> : null}
      {info.error ? <Card role="alert">{info.error.message}</Card> : null}
      {schedule && edit ? (
        <>
          <ScheduleForm
            agent={agent}
            schedule={schedule}
            pending={update.isPending}
            error={update.error?.message}
            onSave={(input) => update.mutate(input)}
          />
          <Button type="button" size="field" className="w-fit" onClick={() => setEdit(false)}>
            Cancel editing
          </Button>
        </>
      ) : null}
      {schedule && !edit ? (
        <>
          <Card className="grid gap-3">
            <p className="whitespace-pre-wrap wrap-anywhere">{schedule.instruction}</p>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted">Timing</dt>
                <dd>
                  {schedule.at
                    ? showScheduleTime(schedule.at)
                    : `${schedule.cron} (${schedule.timeZone})`}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Next run</dt>
                <dd>{showScheduleTime(schedule.nextRunAt)}</dd>
              </div>
              <div>
                <dt className="text-muted">Last run</dt>
                <dd>{showScheduleTime(schedule.lastRunAt)}</dd>
              </div>
            </dl>
            {schedule.lastError ? (
              <p className="text-sm text-bad" role="alert">
                {schedule.lastError}
              </p>
            ) : null}
          </Card>
          <section aria-label="Run history" className="grid gap-2">
            <h2 className="font-medium">Run history</h2>
            {run.isSuccess ? (
              <p role="status" className="text-sm text-muted">
                Run requested.
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-bad">
                {error}
              </p>
            ) : null}
            {history.isPending ? <Card role="status">Loading run history…</Card> : null}
            {history.isSuccess && !history.data.runs.length ? (
              <EmptyState
                placement="section"
                icon={History}
                title="No runs yet"
                description="Results will appear here after the first run."
              />
            ) : null}
            {history.data?.runs.length ? (
              <Card padding="none">
                <ul className="divide-y divide-glass-edge">
                  {history.data.runs.map((item) => (
                    <li key={item.id} className="grid gap-1 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>{showScheduleTime(item.dueAt)}</span>
                        <span className="text-sm text-muted capitalize">
                          {item.status}
                          {item.manual ? ' · Manual' : ''}
                        </span>
                      </div>
                      {item.error ? <p className="text-sm text-bad">{item.error}</p> : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </section>
        </>
      ) : null}
      {schedule && removing ? (
        <DeleteConfirmationDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onExitComplete={() => setRemoving(false)}
          name={schedule.name}
          title="Delete schedule?"
          action="Delete schedule"
          busy={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
        >
          Future runs will be cancelled.
        </DeleteConfirmationDialog>
      ) : null}
    </Page>
  );
}
