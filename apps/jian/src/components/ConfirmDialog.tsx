import { Button } from './Button';
import { Dialog } from './Dialog';
import { OverlayActions } from './Overlay';

/** Asks before something that cannot be taken back. */
export function ConfirmDialog({
  open,
  title,
  text,
  action,
  busy = false,
  danger = true,
  onConfirm,
  onOpenChange,
}: {
  open: boolean;
  title: string;
  text: string;
  /** What the button does, as it says it. */
  action: string;
  busy?: boolean;
  /** It takes something away. */
  danger?: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} closeButton={false}>
      <div className="grid gap-2 p-7">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="text-sm leading-relaxed text-muted wrap-anywhere">{text}</p>
        <OverlayActions>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            variant={danger ? 'outline' : 'primary'}
            className={danger ? 'border-transparent! bg-bad! text-canvas! hover:opacity-85' : ''}
          >
            {action}
          </Button>
        </OverlayActions>
      </div>
    </Dialog>
  );
}
