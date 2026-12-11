import { useMutation } from '@tanstack/react-query';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { llmApi } from '../../api/llm';
import {
  deleteConversationMutation,
  updateConversationMutation,
} from '../../queries/conversations';
import { Button } from '../ui/Button';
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
  blocked?: boolean;
}

export function ConversationDialog({
  title,
  gatewayId,
  agentId,
  conversationId,
  open,
  close,
  onExitComplete,
}: DialogProps) {
  const update = useMutation(updateConversationMutation(gatewayId, agentId, conversationId));
  const suggestion = useMutation({
    mutationFn: () => llmApi.suggestConversationTitle(gatewayId, agentId, conversationId),
  });
  const [name, setName] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();
  const nextTitle = name.trim();
  const busy = update.isPending || suggestion.isPending;
  const canSave = Boolean(nextTitle) && nextTitle !== title && nextTitle.length <= 120 && !busy;
  const error = update.error ?? suggestion.error;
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
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
          <InputField
            ref={field}
            label="Title"
            autoComplete="off"
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            readOnly={busy}
          />
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              suggestion.mutate(undefined, {
                onSuccess: ({ title: suggestedTitle }) => setName(suggestedTitle),
              })
            }
          >
            {suggestion.isPending ? (
              <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" />
            ) : (
              <Sparkles size={14} aria-hidden="true" />
            )}
            Generate with AI
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error.message}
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

export function DeleteConversationDialog({
  title,
  gatewayId,
  agentId,
  conversationId,
  open,
  close,
  onExitComplete,
  blocked,
}: DialogProps) {
  const remove = useMutation(deleteConversationMutation(gatewayId));
  return (
    <Overlay
      title="Delete conversation?"
      size="form"
      open={open}
      onOpenChange={(next) => {
        if (!next && !remove.isPending) close();
      }}
      onExitComplete={onExitComplete}
      closeButton={false}
    >
      <div className="grid gap-2 p-7">
        <h2 className="text-lg font-semibold">Delete conversation?</h2>
        <p className="text-sm text-muted wrap-anywhere">
          This permanently deletes <strong>{title}</strong> and its messages.
        </p>
        {remove.error ? (
          <p role="alert" className="text-sm text-bad">
            {remove.error.message}
          </p>
        ) : null}
      </div>
      <OverlayActions>
        <Button type="button" variant="ghost" disabled={remove.isPending} onClick={close}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="danger"
          disabled={blocked || remove.isPending}
          onClick={() => remove.mutate({ agentId, conversationId }, { onSuccess: close })}
        >
          Delete conversation
        </Button>
      </OverlayActions>
    </Overlay>
  );
}
