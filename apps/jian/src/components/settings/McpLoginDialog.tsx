import { LoaderCircle } from 'lucide-react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';

interface Props {
  open: boolean;
  /** The server or plugin being signed in to. */
  name: string;
  /** Why the sign-in ended without an account; none while it is under way. */
  failure: string | null;
  onOpenChange: (open: boolean) => void;
}

/**
 * While the person signs in to a server, or to a plugin's service, in the browser that opened.
 * The service sends them back to the gateway's own page, which finishes it; this waits for that,
 * and closing it stops waiting.
 */
export function McpLoginDialog({ open, name, failure, onOpenChange }: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Sign in to ${name}`}
      closeButton={false}
    >
      <div className="grid grid-cols-1 gap-4 p-7">
        <h2 className="text-lg font-semibold tracking-tight">Sign in to {name}</h2>
        {failure ? (
          <p role="alert" className="text-sm leading-relaxed text-bad wrap-anywhere">
            {failure}
          </p>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm leading-relaxed text-muted">
            <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
            Waiting for you to finish in the browser…
          </p>
        )}
        <OverlayActions>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {failure ? 'Close' : 'Cancel'}
          </Button>
        </OverlayActions>
      </div>
    </Dialog>
  );
}
