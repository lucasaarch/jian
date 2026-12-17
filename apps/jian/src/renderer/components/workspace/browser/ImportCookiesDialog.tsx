import { ArrowLeft, Cookie, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  BrowserScope,
  CookieSource,
  CookieSourceId,
  InspectorBrowserBridge,
} from '../../../../shared/browser';
import { Button } from '../../ui/Button';
import { Overlay, OverlayActions } from '../../ui/Overlay';
import { toast } from '../../ui/Toaster';

export function ImportCookiesDialog({
  bridge,
  scope,
  url,
  open,
  onOpenChange,
  onImported,
}: {
  bridge: InspectorBrowserBridge;
  scope: BrowserScope;
  url: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}) {
  const [sources, setSources] = useState<CookieSource[]>([]);
  const [source, setSource] = useState<CookieSource>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const site = siteFrom(url);

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    setLoading(true);
    setError('');
    setSource(undefined);
    void bridge
      .cookieSources()
      .then(
        (available) => {
          if (mounted) setSources(available);
        },
        (reason: unknown) => {
          if (mounted) setError(errorMessage(reason));
        },
      )
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [bridge, open]);

  async function importFrom(sourceId: CookieSourceId, hostname?: string) {
    setBusy(true);
    setError('');
    try {
      const result = await bridge.importCookies(scope, sourceId, hostname);
      const browserName = source?.name ?? 'browser';
      const imported = result.imported === 1 ? '1 cookie' : `${result.imported} cookies`;
      const skipped = result.skipped ? `; ${result.skipped} could not be imported` : '';
      toast.success(
        result.imported
          ? `Imported ${imported} from ${browserName}${skipped}`
          : `No cookies imported from ${browserName}`,
      );
      if (result.imported > 0) onImported();
      onOpenChange(false);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Overlay
      size="form"
      open={open}
      title="Import browser cookies"
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <div className="grid gap-4 p-7">
        {source ? (
          <>
            <button
              type="button"
              className="flex w-fit items-center gap-2 text-sm text-muted hover:text-ink"
              disabled={busy}
              onClick={() => setSource(undefined)}
            >
              <ArrowLeft size={15} aria-hidden="true" /> Choose another browser
            </button>
            <h2 className="text-lg font-semibold tracking-tight">
              Import cookies from {source.name}
            </h2>
            <p className="text-sm leading-relaxed text-muted">
              Cookies are copied into this agent's integrated browser and shared across its
              conversations. The agent can access sites using your signed-in sessions. Cookie values
              stay on this device. macOS may ask for access to {source.name} or its Keychain.
            </p>
            {error ? (
              <p role="alert" className="text-sm text-bad-ink">
                {error}
              </p>
            ) : null}
            <OverlayActions>
              <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void importFrom(source.id)}>
                {busy ? <LoaderCircle size={15} className="animate-spin" /> : null}
                All sites
              </Button>
              {site ? (
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => void importFrom(source.id, site)}
                >
                  {busy ? <LoaderCircle size={15} className="animate-spin" /> : null}
                  Only {site}
                </Button>
              ) : null}
            </OverlayActions>
          </>
        ) : (
          <>
            <h2 className="text-lg font-semibold tracking-tight">Import cookies</h2>
            <p className="text-sm leading-relaxed text-muted">
              Choose a browser to copy its saved login cookies into Jian's integrated browser.
            </p>
            {loading ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted">
                <LoaderCircle size={15} className="animate-spin" /> Looking for browsers…
              </p>
            ) : sources.length ? (
              <div className="grid gap-2">
                {sources.map((item) => (
                  <Button
                    key={item.id}
                    className="justify-start"
                    disabled={busy}
                    onClick={() => {
                      setError('');
                      setSource(item);
                    }}
                  >
                    <Cookie size={15} aria-hidden="true" /> {item.name}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">
                {error ||
                  'No Chrome or Safari cookie stores were found. This feature is available on macOS.'}
              </p>
            )}
            {error && sources.length ? (
              <p role="alert" className="text-sm text-bad-ink">
                {error}
              </p>
            ) : null}
            <OverlayActions>
              <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
            </OverlayActions>
          </>
        )}
      </div>
    </Overlay>
  );
}

function siteFrom(value: string) {
  const url = URL.parse(value);
  return url && ['http:', 'https:'].includes(url.protocol) ? url.hostname : undefined;
}

function errorMessage(reason: unknown) {
  const message = reason instanceof Error ? reason.message : '';
  return (
    message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') ||
    'Cookies could not be imported.'
  );
}
