import { ListTodo, UsersRound } from 'lucide-react';
import { useState } from 'react';
import type {
  ConversationControl,
  ConversationControlAction,
  ConversationObjective,
} from '../../api/conversation-control';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { InputField } from '../ui/InputField';
import { ConversationToolbarPopover } from './ConversationToolbarPopover';

type UpdateControl = (action: ConversationControlAction) => Promise<boolean>;

const objectiveStatus: Record<ConversationObjective['status'], string> = {
  active: 'Active',
  blocked: 'Blocked',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function ConversationControls({
  objective,
  workers,
  pending,
  error,
  unavailable,
  disabled,
  onUpdate,
}: {
  objective: ConversationObjective | null;
  workers: ConversationControl['workers'];
  pending: boolean;
  error: Error | null;
  unavailable: Error | null;
  disabled?: boolean;
  onUpdate: UpdateControl;
}) {
  const running = workers.filter(({ status }) => status === 'running').length;
  const workerCount = running || workers.length;
  const objectiveLabel = objective
    ? `Objective: ${objectiveStatus[objective.status]}`
    : 'Objective';
  const workersLabel = running ? `Workers: ${running} running` : 'Workers';
  const problem = error ?? unavailable;
  return (
    <>
      <ConversationToolbarPopover
        title="Objective"
        label={objectiveLabel}
        caption={objectiveLabel}
        icon={ListTodo}
        iconTone={
          objective?.status === 'blocked'
            ? 'bad'
            : objective?.status === 'active'
              ? 'good'
              : undefined
        }
      >
        {problem ? (
          <p role="alert" className="text-sm text-bad">
            {problem.message}
          </p>
        ) : null}
        <ObjectiveSettings
          objective={objective}
          disabled={Boolean(disabled || pending || unavailable)}
          onUpdate={onUpdate}
        />
      </ConversationToolbarPopover>
      <ConversationToolbarPopover
        title="Workers"
        label={workersLabel}
        caption={running ? `${running} running` : 'Workers'}
        icon={UsersRound}
        iconTone={running ? 'good' : undefined}
        count={workerCount}
      >
        {problem ? (
          <p role="alert" className="text-sm text-bad">
            {problem.message}
          </p>
        ) : null}
        <WorkerList workers={workers} pending={Boolean(disabled || pending)} onUpdate={onUpdate} />
      </ConversationToolbarPopover>
    </>
  );
}

function ObjectiveSettings({
  objective,
  disabled,
  onUpdate,
}: {
  objective: ConversationObjective | null;
  disabled: boolean;
  onUpdate: UpdateControl;
}) {
  const [input, setInput] = useState<string>();
  const text = input ?? objective?.text ?? '';
  const open = objective?.status === 'active' || objective?.status === 'blocked';
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = text.trim();
        if (!trimmed || disabled) return;
        void onUpdate({ action: 'objective', status: 'active', text: trimmed }).then((saved) => {
          if (saved) setInput(undefined);
        });
      }}
    >
      <InputField
        label="Objective"
        value={text}
        maxLength={4000}
        disabled={disabled}
        onChange={(event) => setInput(event.target.value)}
      />
      {objective ? (
        <div className="grid gap-1 text-sm text-muted">
          <p>{objectiveStatus[objective.status]}</p>
          {objective.note ? <p className="wrap-anywhere">{objective.note}</p> : null}
          {objective.continuations ? <p>Continuations: {objective.continuations}</p> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="field" type="submit" disabled={disabled || !text.trim()}>
          Set objective
        </Button>
        {open ? (
          <>
            <Button
              size="field"
              type="button"
              disabled={disabled}
              onClick={() => void onUpdate({ action: 'objective', status: 'completed' })}
            >
              Mark complete
            </Button>
            <Button
              size="field"
              type="button"
              variant="danger"
              disabled={disabled}
              onClick={() => void onUpdate({ action: 'objective', status: 'cancelled' })}
            >
              Cancel objective
            </Button>
          </>
        ) : null}
      </div>
    </form>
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
  if (!workers.length)
    return <p className="text-sm text-muted">No workers in this conversation.</p>;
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
