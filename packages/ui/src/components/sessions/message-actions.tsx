'use client';

import { Check, Copy, Reply } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { HoverTip } from '../../kit';
import type { Message } from '../../lib/api';
import { RecallAction } from '../memories/recall-action';

/** Keep the stored id even when the panel has joined several messages into one Markdown tree. */
export function bubbleActions(
  message: Message,
  onReply?: (message: Message) => void,
  sources?: Message[],
) {
  if (message.call) return undefined;
  return (text: string, offset: number) => {
    let source = message;
    if (sources) {
      for (const item of sources) {
        source = item;
        if (offset < item.content.length + 2) break;
        offset -= item.content.length + 2;
      }
    }
    const excerpt = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    const stored = source.content.replace(/\s+/g, ' ').trim();
    const target = stored.includes(excerpt) ? { ...source, content: text } : source;
    return (
      <MessageActions
        message={source}
        copyText={text}
        onReply={onReply ? () => onReply(target) : undefined}
      />
    );
  };
}

export function MessageActions({
  message,
  onReply,
  copyText = message?.content ?? '',
}: {
  message?: Message;
  onReply?: () => void;
  copyText?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <fieldset className="message-tools" aria-label="Message actions">
      {message?.role === 'assistant' && message.hasMemories && message.runId && (
        <RecallAction profileId={message.profileId} runId={message.runId} />
      )}
      {onReply && (
        <HoverTip tip="Reply to message">
          <button
            type="button"
            className="message-tool"
            aria-label="Reply to message"
            onClick={onReply}
          >
            <Reply size={14} />
          </button>
        </HoverTip>
      )}
      {copyText && (
        <HoverTip tip={copied ? 'Copied' : 'Copy message'}>
          <button
            type="button"
            className="message-tool"
            aria-label="Copy message"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  copyText.replace(/\[Attached media: [0-9a-f-]{36}\]/g, '').trim(),
                );
                setCopied(true);
                clearTimeout(timer.current);
                timer.current = setTimeout(() => setCopied(false), 1500);
              } catch {
                toast.error('The message could not be copied.');
              }
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </HoverTip>
      )}
    </fieldset>
  );
}

export function MessageReactions({
  message,
  agentName = 'Agent',
}: {
  message: Message;
  agentName?: string;
}) {
  const reactions = message.reactions?.filter((reaction) => reaction.actor === 'agent') ?? [];
  if (!reactions.length) return null;
  return (
    <div className="message-reactions" role="status" aria-label="Message reactions">
      {reactions.map((reaction) => (
        <span
          key={`${reaction.actor}:${reaction.emoji}`}
          className="reaction-badge"
          role="img"
          title={`${agentName} reacted ${reaction.emoji}`}
          aria-label={`${agentName} reacted ${reaction.emoji}`}
        >
          {reaction.emoji}
        </span>
      ))}
    </div>
  );
}
