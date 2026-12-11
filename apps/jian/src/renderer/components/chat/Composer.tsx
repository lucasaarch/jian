import { Paperclip } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import type { DraftAttachment } from '../../lib/chat/attachments';
import { listBreak } from '../../lib/chat/listBreak';
import { PendingFiles } from './PendingFiles';
import { SendButton } from './SendButton';

export function Composer({
  agentName,
  focusRequest = 0,
  value,
  canSend,
  working,
  canStop,
  onChange,
  onSend,
  onStop,
  files = [],
  notice,
  onAttach,
  onRemoveFile,
  children,
}: {
  agentName: string;
  focusRequest?: number;
  value: string;
  canSend: boolean;
  working: boolean;
  canStop: boolean;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  files?: DraftAttachment[];
  notice?: string;
  onAttach?: (files: File[]) => void;
  onRemoveFile?: (id: string) => void;
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const text = value.trim();
  const stops = working && canStop;

  useEffect(() => {
    if (focusRequest || window.matchMedia('(pointer: fine)').matches) {
      field.current?.focus({ preventScroll: true });
    }
  }, [focusRequest]);

  function send() {
    if (canSend && !working && (text || files.length)) onSend(text);
  }

  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-2 rounded-composer border border-glass-edge bg-floating p-3 shadow-composer transition-colors focus-within:border-ink/18"
      onSubmit={(event) => {
        event.preventDefault();
        if (stops) onStop();
        else send();
      }}
    >
      {onRemoveFile ? (
        <PendingFiles files={files} onRemove={onRemoveFile} disabled={working} />
      ) : null}
      {notice ? (
        <p role="status" className="px-2 text-xs text-muted">
          {notice}
        </p>
      ) : null}
      <textarea
        ref={field}
        rows={1}
        aria-label={`Message ${agentName}`}
        placeholder={`Message ${agentName}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (!onAttach || !pasted.length) return;
          event.preventDefault();
          if (!working) onAttach(pasted);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          if (event.shiftKey) {
            const box = event.currentTarget;
            const next = listBreak(value, box.selectionStart, box.selectionEnd);
            if (!next) return;
            event.preventDefault();
            onChange(next.text);
            requestAnimationFrame(() => box.setSelectionRange(next.caret, next.caret));
            return;
          }
          if (window.matchMedia('(pointer: coarse)').matches) return;
          event.preventDefault();
          send();
        }}
        className="field-sizing-content max-h-48 min-h-10 w-full resize-none rounded-control bg-transparent px-2 py-1.5 text-[15px] leading-relaxed outline-none placeholder:text-muted"
      />
      <div className="flex min-h-9 min-w-0 items-center justify-end gap-2">
        {onAttach ? (
          <>
            <button
              type="button"
              aria-label="Attach files"
              title="Attach files"
              disabled={working}
              onClick={() => picker.current?.click()}
              className="mr-auto grid size-9 shrink-0 place-items-center rounded-control text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-45"
            >
              <Paperclip size={16} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <input
              ref={picker}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,.txt,.md,.csv,.json,.log"
              multiple
              hidden
              aria-label="Files to attach"
              onChange={(event) => {
                onAttach([...(event.currentTarget.files ?? [])]);
                event.currentTarget.value = '';
              }}
            />
          </>
        ) : null}
        {children}
        <SendButton
          agentName={agentName}
          stops={stops}
          disabled={!stops && (!canSend || working || (!text && !files.length))}
        />
      </div>
    </form>
  );
}
