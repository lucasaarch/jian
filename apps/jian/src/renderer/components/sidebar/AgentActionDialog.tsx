import { useMutation } from '@tanstack/react-query';
import type { AgentAction } from '../../hooks/agents/useAgentActions';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { botOf, encodeBot } from '../../lib/bot/descriptor';
import { deleteAgentMutation, updateAgentMutation } from '../../queries/agents';
import { BotStudio } from '../avatar/studio/BotStudio';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { AgentDefaultsDialog } from './AgentDefaultsDialog';
import { EditAgentDialog } from './EditAgentDialog';

export interface AgentDialogProps {
  agent: WorkspaceAgent;
  open: boolean;
  onClose: () => void;
  onExitComplete: () => void;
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

function CustomizeAgentDialog({ agent, open, onClose, onExitComplete }: AgentDialogProps) {
  const update = useMutation(updateAgentMutation(agent.gatewayId));

  return (
    <BotStudio
      open={open}
      bot={botOf(agent)}
      onOpenChange={(next) => {
        if (!next && !update.isPending) onClose();
      }}
      onExitComplete={onExitComplete}
      busy={update.isPending}
      error={update.error?.message}
      onDone={(bot) => {
        if (open && !update.isPending) {
          update.mutate(
            { id: agent.id, changes: { avatar: encodeBot(bot) } },
            { onSuccess: onClose },
          );
        }
      }}
    />
  );
}

export function AgentActionDialog({
  action,
  ...props
}: AgentDialogProps & { action: AgentAction }) {
  switch (action) {
    case 'edit':
      return <EditAgentDialog {...props} />;
    case 'defaults':
      return <AgentDefaultsDialog {...props} />;
    case 'customize':
      return <CustomizeAgentDialog {...props} />;
    case 'delete':
      return <DeleteAgentDialog {...props} />;
  }
}
