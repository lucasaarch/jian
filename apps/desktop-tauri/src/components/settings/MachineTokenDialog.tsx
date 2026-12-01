import { installCommand, isOnlyHere } from '../../lib/machines';
import type { MachineToken } from '../../platform/machinesApi';
import { Button } from '../Button';
import { CopyField } from '../CopyField';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';

/** How a machine is connected, with the token nobody sees again. */
export function MachineTokenDialog({
  open,
  gatewayUrl,
  made,
  connected,
  onOpenChange,
}: {
  open: boolean;
  gatewayUrl: string;
  made: MachineToken | null;
  /** It came, with this token. */
  connected: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const title = made ? `Connect ${made.machine.name}` : '';
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} closeButton={false}>
      {made ? (
        <div className="grid grid-cols-1 gap-4 p-7">
          <div className="grid gap-2">
            <h2 className="text-lg font-semibold tracking-tight wrap-anywhere">{title}</h2>
            <p className="text-sm leading-relaxed text-muted">
              On that machine, with Jian Remote on it, run the command. It asks for the token, which
              is shown only now.
            </p>
          </div>
          {isOnlyHere(gatewayUrl) ? (
            <p className="text-sm leading-relaxed text-bad">
              This address works only on the computer the gateway runs on. From another one, Jian
              Remote connects over https alone.
            </p>
          ) : null}
          <CopyField label="Command" value={installCommand(gatewayUrl)} />
          <CopyField label="Token" value={made.token} />
          <p role="status" className={`text-sm ${connected ? 'text-good' : 'text-muted'}`}>
            {connected ? 'Connected.' : 'Waiting for it to connect.'}
          </p>
          <OverlayActions>
            <Button type="button" variant="primary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </OverlayActions>
        </div>
      ) : null}
    </Dialog>
  );
}
