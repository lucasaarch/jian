import { Popover } from '@base-ui/react/popover';
import { Download, File, FolderOpen, X } from 'lucide-react';
import type { useBrowser } from '../../hooks/useBrowser';
import type { BrowserDownload } from '../../platform/desktop';
import { popupSurface } from '../popup';

const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;

/** How much that is, in units of a thousand, as macOS counts files. */
function sizeOf(bytes: number): string {
  const at = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(bytes || 1) / 3)));
  return new Intl.NumberFormat('en', {
    style: 'unit',
    unit: units[at],
    unitDisplay: at === 0 ? 'long' : 'short',
    maximumFractionDigits: at > 1 ? 1 : 0,
  }).format(bytes / 1000 ** at);
}

function saysOf({ state, received, total, error }: BrowserDownload): string {
  if (state === 'done') return 'In your Downloads folder';
  if (state === 'cancelled') return 'Cancelled';
  if (state === 'failed') return error ?? 'It did not come';
  return total ? `${sizeOf(received)} of ${sizeOf(total)}` : sizeOf(received);
}

/** What the agent's pages brought, behind a button that is there once something was. */
export function BrowserDownloads({ browser }: { browser: ReturnType<typeof useBrowser> }) {
  const all = browser.state?.downloads ?? [];
  if (all.length === 0) return null;
  const going = all.filter(({ state }) => state === 'going');
  const known = going.filter(({ total }) => total);
  const sum = (of: (download: BrowserDownload) => number) =>
    known.reduce((before, download) => before + of(download), 0);
  const part = known.length ? sum(({ received }) => received) / sum(({ total }) => total ?? 0) : 0;

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label="Downloads"
        title="Downloads"
        className="relative grid size-7 shrink-0 cursor-default place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press data-popup-open:text-ink"
      >
        <Download size={16} strokeWidth={1.5} aria-hidden="true" />
        {going.length ? (
          <span
            role="progressbar"
            aria-label="Downloading"
            aria-valuenow={known.length ? Math.round(part * 100) : undefined}
            className="absolute inset-x-1.5 bottom-0.5 h-0.5 overflow-hidden rounded-full bg-glass-edge"
          >
            <span
              className="block h-full rounded-full bg-accent transition-[width]"
              style={{ width: known.length ? `${part * 100}%` : '100%' }}
            />
          </span>
        ) : null}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
          <Popover.Popup aria-label="Downloads" className={`${popupSurface} w-80 p-1.5`}>
            <ul className="grid max-h-80 min-w-0 grid-cols-1 overflow-y-auto overscroll-none">
              {all.map((download) => (
                <Row key={download.id} download={download} browser={browser} />
              ))}
            </ul>
            {going.length < all.length ? (
              <button
                type="button"
                onClick={browser.forgetDownloads}
                className="mt-1 w-full rounded-lg px-2.5 py-2 text-left text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                Clear the list
              </button>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const side =
  'grid size-7 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';

function Row({
  download,
  browser,
}: {
  download: BrowserDownload;
  browser: ReturnType<typeof useBrowser>;
}) {
  const { id, state } = download;
  const name = download.name || 'A file';
  return (
    <li className="flex min-w-0 items-center rounded-lg pr-1 transition-colors hover:bg-glass-hover">
      <button
        type="button"
        title={state === 'done' ? `Open ${name}` : name}
        disabled={state !== 'done'}
        onClick={() => browser.openDownload(id)}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <File size={15} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-muted" />
        <span className="grid min-w-0 flex-1 grid-cols-1">
          <span className="truncate">{name}</span>
          <span className={`truncate text-xs ${state === 'failed' ? 'text-bad' : 'text-muted'}`}>
            {saysOf(download)}
          </span>
        </span>
      </button>
      {state === 'going' ? (
        <button
          type="button"
          aria-label={`Cancel ${name}`}
          title="Cancel"
          onClick={() => browser.cancelDownload(id)}
          className={side}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
      {state === 'done' ? (
        <button
          type="button"
          aria-label={`Show ${name} in Finder`}
          title="Show in Finder"
          onClick={() => browser.revealDownload(id)}
          className={side}
        >
          <FolderOpen size={14} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}
