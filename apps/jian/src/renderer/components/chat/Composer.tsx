import { Paperclip } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { attachmentAccept, type DraftAttachment } from '../../lib/chat/attachments';
import { listBreak } from '../../lib/chat/listBreak';
import { ComposerTool } from './ComposerTool';
import { PendingFiles } from './PendingFiles';
import { SendButton } from './SendButton';

export function Composer({
  agentName,
  focusRequest = 0,
  value,
  canSend,
  working,
  canStop,
  submitWhileWorking = false,
  steering = false,
  onChange,
  onSend,
  onStop,
  files = [],
  sources,
  notice,
  microphone,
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
  submitWhileWorking?: boolean;
  steering?: boolean;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  files?: DraftAttachment[];
  sources?: ReactNode;
  notice?: string;
  microphone?: ReactNode;
  onAttach?: (files: File[]) => void;
  onRemoveFile?: (id: string) => void;
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const text = value.trim();
  const stops = working && canStop;
  const canSubmit =
    canSend && (working ? submitWhileWorking && Boolean(text) : Boolean(text || files.length));

  useEffect(() => {
    if (focusRequest || window.matchMedia('(pointer: fine)').matches) {
      field.current?.focus({ preventScroll: true });
    }
  }, [focusRequest]);

  function send() {
    if (canSubmit) onSend(text);
  }

  const form = (
    <form
      className="relative grid min-w-0 grid-cols-1 gap-2 rounded-composer border border-glass-edge bg-floating p-3 shadow-composer transition-colors focus-within:border-ink/18"
      onSubmit={(event) => {
        event.preventDefault();
        if (stops && !submitWhileWorking) onStop();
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
            <ComposerTool
              icon={Paperclip}
              label="Attach files"
              disabled={working}
              onClick={() => picker.current?.click()}
            />
            <input
              ref={picker}
              type="file"
              accept={attachmentAccept}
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
        {microphone}
        <span className="min-w-0 flex-1" />
        {children}
        {stops && submitWhileWorking ? (
          <SendButton agentName={agentName} stops disabled={false} onStop={onStop} />
        ) : null}
        <SendButton
          agentName={agentName}
          stops={stops && !submitWhileWorking}
          steering={steering}
          disabled={(!stops || submitWhileWorking) && !canSubmit}
        />
      </div>
    </form>
  );
  return (
    <div className="min-w-0">
      {sources ? (
        <div className="mx-3 -mb-2 flex min-w-0 items-center rounded-t-composer border border-b-0 border-glass-edge bg-surface px-2 pt-1 pb-2">
          {sources}
        </div>
      ) : null}
      {form}
    </div>
  );
}
