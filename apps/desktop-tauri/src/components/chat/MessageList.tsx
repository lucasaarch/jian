import type { MessageView } from '@jian/protocol';
import { Check, LoaderCircle, RotateCw, TriangleAlert } from 'lucide-react';
import { useMemo } from 'react';
import { type ToolUse, textOf, toolLabel, toolUses } from '../../lib/thread';
import type { Outgoing } from '../../stores/chatStore';

const said = 'max-w-full whitespace-pre-wrap text-[15px] leading-relaxed [overflow-wrap:anywhere]';
const bubble = `${said} w-fit max-w-[85%] justify-self-end rounded-3xl bg-glass-press px-4 py-2`;

function Tool({ name, outcome }: ToolUse) {
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted">
      {outcome === 'working' ? (
        <LoaderCircle
          size={13}
          className="animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : outcome === 'done' ? (
        <Check size={13} className="text-good" aria-hidden="true" />
      ) : (
        <TriangleAlert size={13} className="text-bad" aria-hidden="true" />
      )}
      <span className="first-letter:uppercase">{toolLabel(name)}</span>
      {outcome === 'failed' ? <span className="sr-only">failed</span> : null}
    </p>
  );
}

function Message({ message, uses }: { message: MessageView; uses: Map<string, ToolUse> }) {
  const text = textOf(message);
  if (message.deleted) return null;
  if (message.author.kind === 'system') {
    return text ? (
      <p className="mx-auto max-w-lg text-center text-xs leading-relaxed whitespace-pre-line text-muted [overflow-wrap:anywhere]">
        {text}
      </p>
    ) : null;
  }
  if (message.author.kind !== 'agent') return <p className={bubble}>{text}</p>;
  const calls = message.parts.flatMap((part) => {
    const use = part.type === 'toolCall' ? uses.get(part.id) : undefined;
    return use ? [use] : [];
  });
  return text || calls.length > 0 ? (
    <div className="grid gap-2">
      {text ? <p className={said}>{text}</p> : null}
      {calls.map((use) => (
        <Tool key={use.id} {...use} />
      ))}
    </div>
  ) : null;
}

/** What was said, what is being said, and what is on its way. */
export function MessageList({
  messages,
  outgoing,
  speech,
  working,
  onRetry,
}: {
  messages: MessageView[];
  outgoing: Outgoing[];
  speech: string;
  working: boolean;
  onRetry: (outgoing: Outgoing) => void;
}) {
  const uses = useMemo(() => toolUses(messages, working), [messages, working]);
  const arrived = new Set(messages.map(({ clientKey }) => clientKey));

  return (
    <div role="log" aria-label="Conversation" className="grid grid-cols-1 gap-5">
      {messages.map((message) => (
        <Message key={message.id} message={message} uses={uses} />
      ))}
      {speech.trim() ? <p className={said}>{speech.trimStart()}</p> : null}
      {outgoing
        .filter(({ clientKey }) => !arrived.has(clientKey))
        .map((item) => (
          <div key={item.clientKey} className="grid gap-1">
            <p className={`${bubble} ${item.error ? '' : 'opacity-60'}`}>{item.text}</p>
            {item.error ? (
              <p role="alert" className="flex items-center justify-end gap-2 text-xs text-bad">
                {item.error}
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-full px-2 py-1 text-ink hover:bg-glass-hover"
                  onClick={() => onRetry(item)}
                >
                  <RotateCw size={12} aria-hidden="true" /> Send again
                </button>
              </p>
            ) : null}
          </div>
        ))}
    </div>
  );
}
