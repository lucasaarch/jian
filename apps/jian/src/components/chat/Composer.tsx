import { Paperclip } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import type { PendingFile } from '../../lib/files';
import { listBreak } from '../../lib/listBreak';
import { GrowingTextarea } from '../GrowingTextarea';
import { PendingFiles } from './PendingFiles';
import { SendButton } from './SendButton';

/** Where a message is written. It is never locked: what is sent while the agent works, it reads. */
export function Composer({
  agentName,
  value,
  canSend = true,
  working,
  files,
  notice,
  onChange,
  onAttach,
  onRemoveFile,
  onSend,
  onStop,
  children,
}: {
  agentName: string;
  value: string;
  /** Sending waits until the conversation has finished loading. */
  canSend?: boolean;
  /** The agent is at work: with nothing written, the button stops it. */
  working: boolean;
  files: PendingFile[];
  /** What should be known of the files before they go. */
  notice?: string;
  onAttach: (files: File[]) => void;
  onRemoveFile: (file: PendingFile) => void;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  /** What stands beside the button, under the text. */
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const text = value.trim();
  const waits = files.some(({ sent }) => !sent);
  const nothing = !text && files.length === 0;
  const stops = working && nothing;

  // Ready to be written in, where that does not bring a keyboard over the screen.
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) field.current?.focus();
  }, []);

  const send = () => {
    if (!canSend || nothing || waits) return;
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
        if (!canSend) return;
        if (stops) onStop();
        else send();
      }}
    >
      <PendingFiles files={files} onRemove={onRemoveFile} />
      {notice ? (
        <p role="note" className="px-2 text-xs text-muted">
          {notice}
        </p>
      ) : null}
      <GrowingTextarea
        ref={field}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (pasted.length === 0) return;
          event.preventDefault();
          onAttach(pasted);
        }}
        aria-label={`Message ${agentName}`}
        placeholder={`Message ${agentName}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="max-h-48 min-h-10 w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-relaxed outline-none placeholder:text-muted"
      />
      <div className="flex min-w-0 items-center justify-end gap-2">
        <button
          type="button"
          aria-label="Attach files"
          title="Attach files"
          onClick={() => picker.current?.click()}
          className="mr-auto grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Paperclip size={16} strokeWidth={1.6} aria-hidden="true" />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          aria-hidden="true"
          data-testid="file-picker"
          onChange={(event) => {
            onAttach([...(event.target.files ?? [])]);
            // The same one may be picked again.
            event.target.value = '';
          }}
        />
        {children}
        <SendButton
          agentName={agentName}
          stops={stops}
          disabled={!canSend || (!stops && (nothing || waits))}
        />
      </div>
    </form>
  );
}
