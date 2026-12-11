import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { agentQuery, updateAgentMutation } from '../../queries/agents';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import type { AgentDialogProps } from './AgentActionDialog';

const textAreaClass =
  'w-full resize-y rounded-xl border border-glass-edge bg-glass-hover px-3.5 py-2.5 text-sm text-ink outline-none focus:border-ink/25 focus:bg-glass-press disabled:opacity-50';

export function EditAgentDialog({ agent, open, onClose, onExitComplete }: AgentDialogProps) {
  const details = useQuery({ ...agentQuery(agent.gatewayId, agent.id), enabled: open });
  const update = useMutation(updateAgentMutation(agent.gatewayId));
  const formId = useId();
  const [name, setName] = useState(agent.name);
  const nextName = name.trim();
  const validName = Boolean(nextName) && nextName.length <= 80 && nextName.split(' ').length <= 2;

  return (
    <Overlay
      title="Edit agent"
      size="form"
      closeButton={false}
      open={open}
      onOpenChange={(next) => {
        if (!next && !update.isPending) onClose();
      }}
      onExitComplete={onExitComplete}
    >
      <div className="grid gap-5 p-7">
        <h2 className="text-lg font-semibold tracking-tight">Edit agent</h2>
        {details.data ? (
          <form
            id={formId}
            className="grid min-w-0 gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!open || !validName || update.isPending) return;
              const form = new FormData(event.currentTarget);
              const description = String(form.get('description') ?? '').trim() || null;
              const instructions = String(form.get('instructions') ?? '').trim() || null;
              update.mutate(
                { id: agent.id, changes: { name: nextName, description, instructions } },
                { onSuccess: onClose },
              );
            }}
          >
            <InputField
              label="Name"
              autoComplete="off"
              maxLength={80}
              required
              value={name}
              error={name && !validName ? 'Use up to 80 characters and one space.' : undefined}
              disabled={update.isPending}
              onChange={(event) => setName(event.target.value)}
            />
            <label className="grid gap-1.5 text-[13px] font-medium">
              Description
              <textarea
                name="description"
                defaultValue={details.data.description ?? ''}
                maxLength={500}
                rows={2}
                disabled={update.isPending}
                className={textAreaClass}
              />
              <small className="text-xs font-normal text-muted">
                A short summary shown at the start of a chat and shared with the agent as context.
              </small>
            </label>
            <label className="grid gap-1.5 text-[13px] font-medium">
              Instructions
              <textarea
                name="instructions"
                defaultValue={details.data.instructions ?? ''}
                maxLength={20_000}
                rows={6}
                disabled={update.isPending}
                className={textAreaClass}
              />
            </label>
            {update.error ? (
              <p role="alert" className="text-sm text-bad">
                {update.error.message}
              </p>
            ) : null}
          </form>
        ) : details.isError ? (
          <div className="grid justify-items-start gap-3">
            <p role="alert" className="text-sm text-bad">
              {details.error.message}
            </p>
            <Button type="button" onClick={() => void details.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted">
            Loading agent…
          </p>
        )}
        <OverlayActions>
          <Button type="button" variant="ghost" disabled={update.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={!details.data || !validName || update.isPending}
          >
            Save changes
          </Button>
        </OverlayActions>
      </div>
    </Overlay>
  );
}
