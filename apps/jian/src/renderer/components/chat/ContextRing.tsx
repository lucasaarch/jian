import { Popover } from '@base-ui/react/popover';
import { popupSurface } from '../ui/popup';

const RADIUS = 7;
const AROUND = 2 * Math.PI * RADIUS;
const tokenCount = new Intl.NumberFormat('en');

export function ContextRing({ used, limit }: { used?: number; limit?: number }) {
  if (used === undefined || !limit) return null;
  const full = Math.min(100, Math.round((used / limit) * 100));

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Context: ${full}% full on the last turn`}
        title="Conversation context"
        className="grid size-8 shrink-0 place-items-center rounded-control text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press"
      >
        <svg viewBox="0 0 18 18" aria-hidden="true" className="size-4.5 -rotate-90">
          <circle
            cx="9"
            cy="9"
            r={RADIUS}
            fill="none"
            strokeWidth="2"
            className="stroke-current opacity-25"
          />
          <circle
            cx="9"
            cy="9"
            r={RADIUS}
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={AROUND}
            strokeDashoffset={AROUND * (1 - full / 100)}
            className={`transition-[stroke-dashoffset] duration-700 motion-reduce:transition-none ${full >= 94 ? 'stroke-bad' : 'stroke-ink'}`}
          />
        </svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={8} className="z-50">
          <Popover.Popup aria-label="Conversation context" className={`${popupSurface} w-56 p-3.5`}>
            <p className="font-medium">Conversation context</p>
            <p className="mt-1 text-muted">
              {tokenCount.format(used)} of {tokenCount.format(limit)} input tokens used in the last
              model request.
            </p>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
