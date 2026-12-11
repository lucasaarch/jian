import { type FormEvent, useId, useState } from 'react';
import type { ConnectGatewayInput, GatewayConnection } from '../../../shared/desktop';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { useMachineAction } from './useMachineAction';

export function GatewayConnectionDialog({
  connection,
  onConnect,
  onDisconnect,
  onClose,
}: {
  connection?: GatewayConnection;
  onConnect: (input: ConnectGatewayInput) => Promise<GatewayConnection>;
  onDisconnect: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const formId = useId();
  const [open, setOpen] = useState(true);
  const { busy, error, run } = useMachineAction();
  const title = connection ? `Disconnect ${connection.name}?` : 'Connect a self-hosted gateway';
  const close = () => setOpen(false);

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const url = String(fields.get('url') ?? '').trim();
    const token = String(fields.get('token') ?? '').trim();
    const name = String(fields.get('name') ?? '').trim();
    void run(() => onConnect({ url, token, name: name || undefined }), close);
  }

  return (
    <Overlay
      title={title}
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
      onExitComplete={onClose}
      size="form"
      closeButton={false}
    >
      <div className="grid gap-4 px-7 pt-7">
        <h2 className="text-lg font-semibold wrap-anywhere">{title}</h2>
        {connection ? (
          <p className="text-sm text-muted">
            This removes the connection from this app. The gateway keeps its agents and
            conversations.
          </p>
        ) : (
          <form id={formId} className="grid gap-4" onSubmit={connect}>
            <InputField
              label="Gateway URL"
              name="url"
              type="url"
              required
              maxLength={4096}
              placeholder="https://gateway.example.com"
            />
            <InputField
              label="Gateway token"
              name="token"
              type="password"
              autoComplete="off"
              required
              maxLength={4096}
            />
            <InputField label="Name (optional)" name="name" maxLength={100} />
          </form>
        )}
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
      </div>
      <OverlayActions>
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        {connection ? (
          <Button
            type="button"
            variant="danger"
            disabled={busy}
            onClick={() => void run(() => onDisconnect(connection.id), close)}
          >
            {busy ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        ) : (
          <Button type="submit" form={formId} variant="primary" disabled={busy}>
            {busy ? 'Connecting…' : 'Connect'}
          </Button>
        )}
      </OverlayActions>
    </Overlay>
  );
}
