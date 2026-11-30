import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import { listBreak } from '../../lib/listBreak';
import { GrowingTextarea } from '../GrowingTextarea';
import { SendButton } from './SendButton';

/** Where a message is written. It is never locked: what is sent while the agent works, it reads. */
export function Composer({
  agentName,
  value,
  working,
  onChange,
  onSend,
  onStop,
  children,
}: {
  agentName: string;
  value: string;
  /** The agent is at work: with nothing written, the button stops it. */
  working: boolean;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  /** What stands beside the button, under the text. */
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const text = value.trim();
  const stops = working && !text;

  // Ready to be written in, where that does not bring a keyboard over the screen.
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) field.current?.focus();
  }, []);

  const send = () => {
    if (!text) return;
    onSend(text);
    onChange('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter that ends an input method's word is not the one that sends.
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    if (event.shiftKey) {
      const { currentTarget: box } = event;
      const next = listBreak(value, box.selectionStart, box.selectionEnd);
      if (!next) return;
      event.preventDefault();
      onChange(next.text);
      // Once the field holds the new text: before it, the caret would be moved to its end.
      requestAnimationFrame(() => box.setSelectionRange(next.caret, next.caret));
      return;
    }
    // A touch keyboard has no Shift to hold: there Enter breaks the line and the button sends.
    if (window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    send();
  };

  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-2 rounded-3xl border border-glass-edge bg-surface p-3 shadow-glass transition-colors focus-within:border-ink/18"
      onSubmit={(event) => {
        event.preventDefault();
        if (stops) onStop();
        else send();
      }}
    >
      <GrowingTextarea
        ref={field}
        aria-label={`Message ${agentName}`}
        placeholder={`Message ${agentName}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="max-h-48 min-h-10 w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-relaxed outline-none placeholder:text-muted"
      />
      <div className="flex min-w-0 items-center justify-end gap-2">
        {children}
        <SendButton agentName={agentName} stops={stops} disabled={!stops && !text} />
      </div>
    </form>
  );
}
