import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { agentRoles } from '../../lib/agents/roles';
import { agentQuery, updateAgentMutation } from '../../queries/agents';
import { Button } from '../ui/Button';
import { fieldClassName } from '../ui/fieldStyle';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { Select } from '../ui/Select';
import type { AgentDialogProps } from './AgentActionDialog';

const roleOptions = [
  { value: '', label: 'No role' },
  ...agentRoles.map(({ id, name }) => ({ value: id, label: name })),
];

export function EditAgentDialog({ agent, open, onClose, onExitComplete }: AgentDialogProps) {
  const details = useQuery({ ...agentQuery(agent.gatewayId, agent.id), enabled: open });
  const update = useMutation(updateAgentMutation(agent.gatewayId));
  const formId = useId();
  const roleId = useId();
  const [selectedRole, setSelectedRole] = useState<string>();
  const roleValue = selectedRole ?? details.data?.role ?? '';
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
              const role = agentRoles.find(({ id }) => id === roleValue)?.id ?? null;
              const instructions = String(form.get('instructions') ?? '').trim() || null;
              update.mutate(
                { id: agent.id, changes: { name: nextName, role, instructions } },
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
            <div className="grid gap-1.5 text-[13px] font-medium">
              <label htmlFor={roleId}>Role</label>
              <Select
                id={roleId}
                label="Role"
                look="field"
                searchLabel="Search roles"
                options={roleOptions}
                value={roleValue}
                onChange={setSelectedRole}
                disabled={update.isPending}
              />
            </div>
            <label className="grid gap-1.5 text-[13px] font-medium">
              Instructions
              <textarea
                name="instructions"
                defaultValue={details.data.instructions ?? ''}
                maxLength={20_000}
                rows={6}
                disabled={update.isPending}
                className={`resize-y py-2.5 ${fieldClassName}`}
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
