import { PhoneOff } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useLayoutEffect, useState } from 'react';
import { createReplyWriter } from '../../hooks/chat/replyWriter';
import type { ConversationCall } from '../../lib/chat/turnRows';
import { RevealedText } from './RevealedText';

export function ConversationCallRecap({ durationMs, summary }: ConversationCall) {
  const seconds = Math.floor(durationMs / 1_000);
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const still = useReducedMotion();
  const [wasPending] = useState(summary === undefined);
  const [revealed, setRevealed] = useState('');
  const writing = wasPending && !still;

  useLayoutEffect(() => {
    if (!writing || !summary) return;
    const writer = createReplyWriter(() => setRevealed(writer.visible), false);
    writer.update(summary);
    void writer.finish();
    return writer.stop;
  }, [summary, writing]);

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
        <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
          <RevealedText text={writing ? revealed : summary} writing={writing} />
        </p>
      ) : (
        <p className="text-xs text-muted">Summary unavailable.</p>
      )}
    </article>
  );
}
