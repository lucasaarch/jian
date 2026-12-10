import { type ReactNode, useEffect, useRef } from 'react';
import { SendButton } from './SendButton';

export function Composer({
  agentName,
  value,
  canSend,
  working,
  canStop,
  onChange,
  onSend,
  onStop,
  children,
}: {
  agentName: string;
  value: string;
  canSend: boolean;
  working: boolean;
  canStop: boolean;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const text = value.trim();
  const stops = working && canStop;

  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) field.current?.focus();
  }, []);

  function send() {
    if (canSend && !working && text) onSend(text);
  }

  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-2 rounded-3xl border border-glass-edge bg-surface p-3 shadow-glass transition-colors focus-within:border-ink/18"
      onSubmit={(event) => {
        event.preventDefault();
        if (stops) onStop();
        else send();
      }}
    >
      <textarea
        ref={field}
        rows={1}
        aria-label={`Message ${agentName}`}
        placeholder={`Message ${agentName}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.shiftKey ||
            event.nativeEvent.isComposing ||
            window.matchMedia('(pointer: coarse)').matches
          )
            return;
          event.preventDefault();
          send();
        }}
        className="field-sizing-content max-h-48 min-h-10 w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-relaxed outline-none placeholder:text-muted"
      />
      <div className="flex min-h-9 min-w-0 items-center justify-end gap-2">
        {children}
        <SendButton
          agentName={agentName}
          stops={stops}
          disabled={!stops && (!canSend || working || !text)}
        />
      </div>
    </form>
  );
}
