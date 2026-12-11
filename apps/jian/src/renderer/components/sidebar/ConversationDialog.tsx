import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import {
  deleteConversationMutation,
  updateConversationMutation,
} from '../../queries/conversations';
import { Button } from '../ui/Button';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';

interface DialogProps {
  title: string;
  gatewayId: string;
  agentId: string;
  conversationId: string;
  open: boolean;
  close: () => void;
  onExitComplete: () => void;
}

export function ConversationDialog({
  kind,
  ...props
}: DialogProps & { kind: 'rename' | 'delete' }) {
  return kind === 'rename' ? <RenameConversation {...props} /> : <DeleteConversation {...props} />;
}

function RenameConversation({
  title,
  gatewayId,
  agentId,
  conversationId,
  open,
  close,
  onExitComplete,
}: DialogProps) {
  const update = useMutation(updateConversationMutation(gatewayId, agentId, conversationId));
  const [name, setName] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();
  const nextTitle = name.trim();
  const canSave =
    Boolean(nextTitle) && nextTitle !== title && nextTitle.length <= 120 && !update.isPending;
  return (
    <Overlay
      title="Rename conversation"
      open={open}
      onOpenChange={(next) => {
        if (!next && !update.isPending) close();
      }}
      onExitComplete={onExitComplete}
      initialFocus={field}
      size="form"
      closeButton={false}
    >
      <form
        id={formId}
        className="grid gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (open && canSave) update.mutate({ title: nextTitle }, { onSuccess: close });
        }}
      >
        <h2 className="text-lg font-semibold">Rename conversation</h2>
        <InputField
          ref={field}
          label="Title"
          autoComplete="off"
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={update.isPending}
        />
        {update.error ? (
          <p role="alert" className="text-sm text-bad">
            {update.error.message}
          </p>
        ) : null}
      </form>
      <OverlayActions>
        <Button type="button" onClick={close} disabled={update.isPending}>
          Cancel
        </Button>
        <Button type="submit" form={formId} variant="primary" disabled={!canSave}>
          Save name
        </Button>
      </OverlayActions>
    </Overlay>
  );
}

function DeleteConversation({
  title,
  gatewayId,
  agentId,
  conversationId,
  open,
  close,
  onExitComplete,
}: DialogProps) {
  const remove = useMutation(deleteConversationMutation(gatewayId));
  return (
    <DeleteConfirmationDialog
      title="Delete conversation?"
      name={title}
      action="Delete conversation"
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      onExitComplete={onExitComplete}
      busy={remove.isPending}
      error={remove.error?.message}
      onConfirm={() => remove.mutate({ agentId, conversationId }, { onSuccess: close })}
    >
      This permanently deletes the conversation and its messages.
    </DeleteConfirmationDialog>
  );
}
