import { Pin } from 'lucide-react';

export function ThreadPin() {
  return <Pin size={13} role="img" aria-label="Pinned" className="shrink-0 text-muted" />;
}

const states = {
  idle: { label: 'Idle', color: 'bg-muted' },
  running: { label: 'Running', color: 'bg-(--info)' },
  done: { label: 'Done', color: 'bg-good' },
  pending: { label: 'Waiting for input', color: 'bg-warn' },
};

export function ThreadStatus({
  waiting,
  working,
  unread,
}: {
  waiting?: boolean;
  working?: boolean;
  unread?: boolean;
}) {
  const status = waiting
    ? states.pending
    : unread
      ? states.done
      : working
        ? states.running
        : states.idle;
  return (
    <span
      role="img"
      aria-label={status.label}
      title={status.label}
      className={`size-1.5 shrink-0 rounded-full ${status.color}`}
    />
  );
}
