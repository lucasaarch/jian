import { Popover } from '@base-ui/react/popover';
import { BookOpenText, Brain, MessageSquareText, Paperclip, Puzzle, Wrench } from 'lucide-react';
import { popupSurface } from '../ui/popup';

const RADIUS = 7;
const AROUND = 2 * Math.PI * RADIUS;
const tokenCount = new Intl.NumberFormat('en');

type Breakdown = {
  conversation: number;
  tools: number;
  skills: number;
  memories: number;
  instructions: number;
  other: number;
};

const categories = [
  { key: 'conversation', label: 'Conversation', icon: MessageSquareText },
  { key: 'tools', label: 'Tools', icon: Wrench },
  { key: 'skills', label: 'Skills', icon: Puzzle },
  { key: 'memories', label: 'Memories', icon: Brain },
  { key: 'instructions', label: 'Instructions', icon: BookOpenText },
  { key: 'other', label: 'Attachments & overhead', icon: Paperclip },
] as const;

export function ContextRing({
  used,
  limit,
  breakdown,
}: {
  used?: number;
  limit?: number;
  breakdown?: Breakdown;
}) {
  if (
    limit === undefined ||
    (used !== undefined && !Number.isFinite(used)) ||
    !Number.isFinite(limit) ||
    limit <= 0
  ) {
    return null;
  }

  const hasUsage = used !== undefined;
  const safeUsed = used === undefined ? 0 : Math.max(0, used);
  const full = Math.min(100, Math.round((safeUsed / limit) * 100));
  const rows =
    breakdown && safeUsed > 0
      ? categories.map(({ key, label, icon }) => ({
          key,
          label,
          icon,
          tokens: breakdown[key],
          percent: Math.round((breakdown[key] / safeUsed) * 100),
        }))
      : [];

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Context: ${full}% full${hasUsage ? ' on the last turn' : ''}`}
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
          <Popover.Popup
            aria-label="Conversation context"
            className={`${popupSurface} w-72 max-w-[calc(100vw-2rem)] p-3.5`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">Context usage</p>
                <p className="mt-0.5 text-xs text-muted">
                  {hasUsage ? 'Last model request' : 'No model request yet'}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${full >= 94 ? 'bg-bad/10 text-bad' : 'bg-glass text-ink'}`}
              >
                {full}%
              </span>
            </div>
            <p className="mt-3 text-sm font-medium">
              {tokenCount.format(safeUsed)}{' '}
              <span className="font-normal text-muted">/ {tokenCount.format(limit)} tokens</span>
            </p>
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-glass-press"
              role="progressbar"
              aria-label="Context window used"
              aria-valuenow={full}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className={`h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${full >= 94 ? 'bg-bad' : 'bg-accent'}`}
                style={{ width: `${full}%` }}
              />
            </div>
            {rows.length ? (
              <div className="mt-3 grid gap-2">
                {rows.map(({ key, label, icon: Icon, tokens, percent }) => (
                  <div
                    key={key}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-muted">
                      <Icon size={13} aria-hidden="true" className="shrink-0" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="tabular-nums text-ink">
                      {tokenCount.format(tokens)} <span className="text-muted">({percent}%)</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
