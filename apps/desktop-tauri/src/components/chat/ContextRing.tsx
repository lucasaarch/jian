import { Popover } from '@base-ui/react/popover';
import type { ThreadContext } from '@jian/protocol';
import { percent } from '../../lib/format';
import { ContextMeter } from '../inspector/ContextMeter';
import { popupSurface } from '../popup';

const RADIUS = 7;
const AROUND = 2 * Math.PI * RADIUS;

/** How full the conversation is, at a glance; and behind it all there is to know of that. */
export function ContextRing({
  context,
  working,
  onSummarize,
}: {
  context: ThreadContext | undefined;
  working: boolean;
  onSummarize: () => void;
}) {
  if (!context) return null;
  const { latest } = context;
  const full = latest?.limit ? percent(latest.used, latest.limit) : 0;

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Context: ${full}% full`}
        title="Context"
        className="grid size-8 shrink-0 place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press data-popup-open:text-ink"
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
            className={`transition-[stroke-dashoffset] duration-700 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${full === 0 ? 'stroke-transparent' : full >= 94 ? 'stroke-bad' : 'stroke-ink'}`}
          />
        </svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="start"
          sideOffset={8}
          // Short of room on the right it moves over, and does not turn to the left.
          collisionAvoidance={{ align: 'shift' }}
          className="z-50"
        >
          <Popover.Popup
            aria-label="Context"
            className={`${popupSurface} w-80 max-w-[calc(100vw-2rem)] px-4 pt-3 pb-4`}
          >
            <ContextMeter context={context} working={working} onSummarize={onSummarize} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
