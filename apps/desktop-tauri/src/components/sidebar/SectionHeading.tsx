import { Plus } from 'lucide-react';

/** A section's name, with the one thing that adds to it as a round button at its end. */
export function SectionHeading({
  children,
  action,
  onAction,
}: {
  children: string;
  /** What the button does, as it says it. */
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="flex h-7 items-center justify-between pr-1 pl-2">
      <p className="text-xs text-muted">{children}</p>
      <button
        type="button"
        aria-label={action}
        title={action}
        onClick={onAction}
        className="grid size-7 place-items-center rounded-full text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
