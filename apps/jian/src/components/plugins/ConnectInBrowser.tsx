import { messageOf } from '../../hooks/threadKeys';
import type { BrowserPhase } from '../../hooks/useBrowserConnect';
import { Button } from '../Button';
import { OverlayActions } from '../Overlay';

/**
 * Connecting a plugin on its service's own page, in the person's browser: nothing to fill in here,
 * then a wait that ends by itself when the gateway has the new account.
 */
export function ConnectInBrowser({
  name,
  phase,
  again,
  ready,
  starting,
  error,
  onStart,
  onReopen,
  onCancel,
  onClose,
  compact = false,
}: {
  name: string;
  phase: BrowserPhase;
  /** It is connected already, so this would add one more account. */
  again: boolean;
  /** Connect waits for this: until the accounts are read, a new one cannot be told apart. */
  ready: boolean;
  starting: boolean;
  error: unknown;
  onStart: () => void;
  onReopen: () => void;
  onCancel: () => void;
  onClose: () => void;
  /** Keeps the action in the plugin heading instead of rendering a connection section. */
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {phase === 'waiting' ? (
          <>
            <span role="status" className="text-xs text-muted">
              Finish in your browser…
            </span>
            <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={onReopen}>
              Open page again
            </Button>
          </>
        ) : (
          <>
            {phase === 'expired' ? (
              <span role="alert" className="text-xs text-bad">
                The browser sign-in expired. Start again.
              </span>
            ) : null}
            {error ? (
              <span role="alert" className="text-xs text-bad">
                {messageOf(error)}
              </span>
            ) : null}
            <Button type="button" variant="primary" disabled={starting || !ready} onClick={onStart}>
              {starting ? 'Opening…' : again ? 'Connect another' : 'Connect'}
            </Button>
          </>
        )}
      </div>
    );
  }

  if (phase === 'waiting') {
    return (
      <section aria-label="Connecting" className="grid grid-cols-1 gap-3">
        <div role="status" className="grid gap-1 rounded-lg bg-ink/5 px-3 py-2.5">
          <p className="text-sm font-medium">Finish in your browser…</p>
          <p className="text-xs leading-relaxed text-muted">
            {name} opened in your browser. This changes by itself once you are done there.
          </p>
        </div>
        <OverlayActions>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" onClick={onReopen}>
            Open the page again
          </Button>
        </OverlayActions>
      </section>
    );
  }

  return (
    <section aria-label="Connect" className="grid grid-cols-1 gap-3">
      {phase === 'expired' ? (
        <p role="alert" className="text-xs leading-relaxed text-bad">
          The page in your browser expired before it was finished. Connect again to start over.
        </p>
      ) : (
        <p className="text-xs leading-relaxed text-muted">
          Connecting opens {name} in your browser, where you choose what it lets the agents reach.
        </p>
      )}
      {error ? (
        <p role="alert" className="text-xs leading-relaxed text-bad">
          {messageOf(error)}
        </p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={onClose}>
          {again ? 'Close' : 'Cancel'}
        </Button>
        <Button type="button" variant="primary" disabled={starting || !ready} onClick={onStart}>
          {starting ? 'Opening…' : again ? 'Connect another' : 'Connect'}
        </Button>
      </OverlayActions>
    </section>
  );
}
