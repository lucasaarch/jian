import { ArrowUp, Square } from 'lucide-react';

export function SendButton({
  agentName,
  stops,
  steering = false,
  onStop,
  disabled,
}: {
  agentName: string;
  stops: boolean;
  steering?: boolean;
  onStop?: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type={onStop ? 'button' : 'submit'}
      aria-label={stops ? `Stop ${agentName}` : steering ? 'Steer turn' : 'Send message'}
      onClick={onStop}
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
