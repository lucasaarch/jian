import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { ProviderAccount } from '../../lib/providers/catalog';
import { updateProviderMutation } from '../../queries/providers';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';

export function ProviderAccountNameDialog({
  gatewayId,
  account,
  open,
  close,
  onExitComplete,
}: {
  gatewayId: string;
  account: ProviderAccount;
  open: boolean;
  close: () => void;
  onExitComplete: () => void;
}) {
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(account.label);
  const update = useMutation(updateProviderMutation(gatewayId));
  const valid = Boolean(name.trim()) && name.trim() !== account.label && !update.isPending;
  return (
    <Overlay
      open={open}
      onExitComplete={onExitComplete}
      onOpenChange={(open) => {
        if (!open && !update.isPending) close();
      }}
      title="Rename account"
      initialFocus={field}
      size="form"
      closeButton={false}
    >
      <form
        id={formId}
        className="grid gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid)
            update.mutate(
              { id: account.id, changes: { label: name.trim() } },
              { onSuccess: close },
            );
        }}
      >
        <h2 className="text-lg font-semibold">Rename account</h2>
        <InputField
          ref={field}
          label="Account name"
          maxLength={60}
          value={name}
          disabled={update.isPending}
          onChange={(event) => setName(event.target.value)}
        />
        {update.error ? (
          <p role="alert" className="text-sm text-bad">
            {update.error.message}
          </p>
        ) : null}
      </form>
      <OverlayActions>
        <Button type="button" variant="ghost" disabled={update.isPending} onClick={close}>
          Cancel
        </Button>
        <Button type="submit" form={formId} variant="primary" disabled={!valid}>
          Save
        </Button>
      </OverlayActions>
    </Overlay>
  );
}
