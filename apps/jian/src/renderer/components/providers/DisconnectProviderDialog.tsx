import { Button } from '../ui/Button';
import { Overlay, OverlayActions } from '../ui/Overlay';

export function DisconnectProviderDialog({
  name,
  busy,
  error,
  open,
  close,
  onExitComplete,
  confirm,
}: {
  name: string;
  busy: boolean;
  error?: string;
  open: boolean;
  close: () => void;
  onExitComplete: () => void;
  confirm: () => void;
}) {
  const title = `Disconnect ${name}?`;
  return (
    <Overlay
      title={title}
      open={open}
      onExitComplete={onExitComplete}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      size="form"
      closeButton={false}
    >
      <div className="grid gap-3 p-7">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted">
          The gateway will remove the saved credential for this connection.
        </p>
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
        <Button type="button" variant="danger" disabled={busy} onClick={confirm}>
          Disconnect
        </Button>
      </OverlayActions>
    </Overlay>
  );
}
