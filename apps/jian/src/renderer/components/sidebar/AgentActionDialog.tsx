import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { AgentAction } from '../../hooks/agents/useAgentActions';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { deleteAgentMutation, updateAgentMutation } from '../../queries/agents';
import { Button } from '../ui/Button';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';

interface AgentDialogProps {
  agent: WorkspaceAgent;
  open: boolean;
  onClose: () => void;
  onExitComplete: () => void;
}

function RenameAgentDialog({ agent, open, onClose, onExitComplete }: AgentDialogProps) {
  const rename = useMutation(updateAgentMutation(agent.gatewayId));
  const nameInput = useRef<HTMLInputElement>(null);
  const formId = useId();
  const [name, setName] = useState(agent.name);
  const next = name.trim();
  const valid =
    Boolean(next) && next !== agent.name && next.length <= 80 && next.split(' ').length <= 2;

  return (
    <Overlay
      open={open}
      onOpenChange={(next) => {
        if (!next && !rename.isPending) onClose();
      }}
      onExitComplete={onExitComplete}
      title="Rename agent"
      initialFocus={nameInput}
      size="form"
      closeButton={false}
    >
      <form
        id={formId}
        className="grid min-w-0 grid-cols-1 gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (!open || !valid || rename.isPending) return;
          rename.mutate({ id: agent.id, changes: { name: next } }, { onSuccess: onClose });
        }}
      >
        <h2 className="text-lg font-semibold tracking-tight">Rename agent</h2>
        <InputField
          ref={nameInput}
          label="Name"
          hint="Use up to 80 characters and one space."
          autoComplete="off"
          maxLength={80}
          value={name}
          disabled={rename.isPending}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
        {rename.error ? (
          <p role="alert" className="text-sm text-bad">
            {rename.error.message}
          </p>
        ) : null}
        <OverlayActions>
          <Button type="button" variant="ghost" disabled={rename.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={!valid || rename.isPending}
          >
            Rename
          </Button>
        </OverlayActions>
      </form>
    </Overlay>
  );
}

function DeleteAgentDialog({ agent, open, onClose, onExitComplete }: AgentDialogProps) {
  const remove = useMutation(deleteAgentMutation(agent.gatewayId));

  return (
    <DeleteConfirmationDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onExitComplete={onExitComplete}
      title="Delete agent?"
      name={agent.name}
      action="Delete agent"
      busy={remove.isPending}
      error={remove.error?.message}
      onConfirm={() => remove.mutate(agent.id, { onSuccess: onClose })}
    >
      This permanently deletes the agent and its conversations.
    </DeleteConfirmationDialog>
  );
}

export function AgentActionDialog({
  action,
  ...props
}: AgentDialogProps & { action: AgentAction }) {
  return action === 'rename' ? <RenameAgentDialog {...props} /> : <DeleteAgentDialog {...props} />;
}
