import { ArrowUp, Square } from 'lucide-react';

/** Sends what is written or, with nothing written to an agent at work, stops it. */
export function SendButton({
  agentName,
  stops,
  disabled,
}: {
  agentName: string;
  stops: boolean;
  disabled: boolean;
}) {
  return (
    <button
      type="submit"
      aria-label={stops ? `Stop ${agentName}` : 'Send message'}
      disabled={disabled}
      className="grid size-8 shrink-0 place-items-center rounded-control bg-accent text-on-accent transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40"
    >
      {stops ? (
        <Square size={12} fill="currentColor" aria-hidden="true" />
      ) : (
        <ArrowUp size={17} aria-hidden="true" />
      )}
    </button>
  );
}
