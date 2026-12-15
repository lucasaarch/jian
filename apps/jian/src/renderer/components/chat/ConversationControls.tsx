import { Ban, CircleAlert, CircleCheck, CirclePause, Target, UsersRound } from 'lucide-react';
import type {
  ConversationControl,
  ConversationControlAction,
  ConversationObjective,
} from '../../api/conversation-control';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { ConversationToolbarPopover } from './ConversationToolbarPopover';

type UpdateControl = (action: ConversationControlAction) => Promise<boolean>;

const objectiveStatus = {
  active: { label: 'In progress', icon: Target, tone: 'good' },
  paused: { label: 'Paused', icon: CirclePause, tone: undefined },
  blocked: { label: 'Blocked', icon: CircleAlert, tone: 'bad' },
  completed: { label: 'Completed', icon: CircleCheck, tone: 'good' },
  cancelled: { label: 'Cancelled', icon: Ban, tone: undefined },
} as const;

function ObjectiveIndicator({
  objective,
  paused,
}: {
  objective: ConversationObjective;
  paused: boolean;
}) {
  const status =
    objectiveStatus[objective.status === 'active' && paused ? 'paused' : objective.status];
  return (
    <ConversationToolbarPopover
      title="Objective"
      label={`Objective: ${status.label}`}
      caption={status.label}
      icon={status.icon}
      iconTone={status.tone}
    >
      <div className="grid gap-2 text-sm">
        <p className="text-muted">{status.label}</p>
        <p className="whitespace-pre-wrap wrap-anywhere">{objective.text}</p>
        {objective.note ? (
          <p className="whitespace-pre-wrap wrap-anywhere text-muted">{objective.note}</p>
        ) : null}
      </div>
    </ConversationToolbarPopover>
  );
}

export function ConversationControls({
  control,
  pending,
  disabled,
  onUpdate,
}: {
  control: ConversationControl | undefined;
  pending: boolean;
  disabled?: boolean;
  onUpdate: UpdateControl;
}) {
  if (!control) return null;
  const { objective, workers, runId, requests } = control;
  const running = workers.filter(({ status }) => status === 'running').length;
  const workerCaption = `${running} ${running === 1 ? 'worker' : 'workers'}`;
  return (
    <>
      {objective ? (
        <ObjectiveIndicator
          objective={objective}
          paused={!runId || requests.some((request) => !request.workerId)}
        />
      ) : null}
      {running > 0 ? (
        <ConversationToolbarPopover
          title="Workers"
          label={`${workerCaption} running`}
          caption={workerCaption}
          icon={UsersRound}
          iconTone="good"
          count={running}
        >
          <WorkerList
            workers={workers}
            pending={Boolean(disabled || pending)}
            onUpdate={onUpdate}
          />
        </ConversationToolbarPopover>
      ) : null}
    </>
  );
}

function WorkerList({
  workers,
  pending,
  onUpdate,
}: {
  workers: ConversationControl['workers'];
  pending: boolean;
  onUpdate: UpdateControl;
}) {
  return (
    <ul aria-label="Workers" className="grid gap-2">
      {workers.map((worker) => (
        <li key={worker.id}>
          <Card padding="sm" className="grid gap-2">
            <p className="wrap-anywhere font-medium">{worker.brief}</p>
            <p className="text-sm text-muted capitalize">{worker.status}</p>
            {worker.result ? <p className="wrap-anywhere">{worker.result}</p> : null}
            {worker.status === 'running' ? (
              <Button
                size="field"
                type="button"
                className="w-fit"
                variant="danger"
                disabled={pending}
                aria-label={`Cancel worker: ${worker.brief}`}
                onClick={() => void onUpdate({ action: 'cancel-worker', id: worker.id })}
              >
                Cancel worker
              </Button>
            ) : null}
          </Card>
        </li>
      ))}
    </ul>
  );
}
