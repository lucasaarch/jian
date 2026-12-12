import { PhoneOff } from 'lucide-react';
import type { ConversationCall } from '../../lib/chat/turnRows';

export function ConversationCallRecap({ durationMs, summary }: ConversationCall) {
  const seconds = Math.floor(durationMs / 1_000);
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <article
      aria-label="Call ended"
      className="grid max-w-[85%] min-w-0 justify-self-end gap-2 rounded-3xl bg-glass-press px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
        <PhoneOff size={15} className="shrink-0 text-muted" aria-hidden="true" />
        <span>Call ended</span>
        <time dateTime={`PT${seconds}S`} className="text-xs font-normal text-muted tabular-nums">
          <span className="sr-only">Call duration </span>
          {duration}
        </time>
      </div>
      {summary === undefined ? (
        <p role="status" className="text-xs text-muted">
          Summarizing…
        </p>
      ) : summary ? (
        <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">{summary}</p>
      ) : (
        <p className="text-xs text-muted">Summary unavailable.</p>
      )}
    </article>
  );
}
