import { useRef } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useImportCookies } from '../../hooks/useBrowser';
import { siteOf } from '../../lib/addresses';
import type { CookieSource } from '../../platform/desktop';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';

/** Bringing logins in is the person's decision, and what the agent can then do is said first. */
export function ImportCookies({
  conversation,
  agentName,
  url,
  source,
  onClose,
  onImported,
}: {
  conversation: string;
  agentName: string;
  /** Of the page in front, whose site can be brought alone. */
  url: string;
  source: CookieSource | null;
  onClose: () => void;
  onImported: () => void;
}) {
  const bring = useImportCookies(conversation);
  // Kept while the dialog goes, so its words do not change on the way.
  const last = useRef(source);
  if (source) last.current = source;
  const name = last.current?.name ?? '';
  const site = siteOf(url);
  const go = (only: string | null) => {
    if (!source || bring.isPending) return;
    bring.mutate(
      { source: source.id, site: only },
      {
        onSuccess: ({ imported, refused }) => {
          const cookies = imported === 1 ? '1 cookie' : `${imported} cookies`;
          toast.success(
            imported === 0
              ? `${name} had no cookies to bring`
              : `${cookies} came from ${name}${refused ? `, and ${refused} could not` : ''}`,
          );
          if (imported > 0) onImported();
        },
        onError: (error) => toast.error(messageOf(error)),
        onSettled: onClose,
      },
    );
  };

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(open) => {
        if (!open && !bring.isPending) onClose();
      }}
      title={`Import cookies from ${name}`}
      closeButton={false}
    >
      <div className="grid gap-2 p-7">
        <h2 className="text-lg font-semibold tracking-tight">Import cookies from {name}</h2>
        <p className="text-sm leading-relaxed text-muted">
          Your logins are copied into {agentName}'s browser, in all its conversations. It stays
          signed in as you, and {agentName} can read those sites in your name. macOS may ask you to
          allow it first.
        </p>
        <OverlayActions>
          <Button type="button" variant="ghost" disabled={bring.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={site ? 'outline' : 'primary'}
            disabled={bring.isPending}
            onClick={() => go(null)}
          >
            All sites
          </Button>
          {site ? (
            <Button type="button" disabled={bring.isPending} onClick={() => go(site)}>
              Only {site}
            </Button>
          ) : null}
        </OverlayActions>
      </div>
    </Dialog>
  );
}
