'use client';

import { Copy } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useCopy } from '../lib/copy';
import { Action } from './action';
import { Overlay, OverlayActions } from './overlay';

/**
 * Asks before something that cannot be taken back. With a `phrase` the action stays off until it
 * is typed as it is written, so what matters most is never done by a stray press or by habit.
 * Without one it is a plain question, for what is lost often enough that typing would be a chore:
 * focus starts on Cancel, so Enter alone keeps everything.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  children,
  phrase,
  action,
  run,
  busy = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  title: string;
  /** What will happen, and what will not. */
  children: ReactNode;
  /** What must be typed: the agent's name. */
  phrase?: string;
  /** What the button does, said on it: "Delete agent". */
  action: string;
  run: () => void;
  busy?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const { copied, failed, copy } = useCopy();
  const field = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const matches = phrase === undefined || (phrase.trim() !== '' && typed.trim() === phrase.trim());

  // Each opening starts empty.
  useEffect(() => {
    if (open) setTyped('');
  }, [open]);

  return (
    <Overlay
      open={open}
      onOpenChange={onOpenChange}
      {...(onOpenChangeComplete ? { onOpenChangeComplete } : {})}
      title={title}
      size="form"
      dismissible={!busy}
      initialFocus={phrase === undefined ? cancel : input}
    >
      <form
        className="grid w-full gap-5 overlay-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (matches && !busy) run();
        }}
      >
        <div className="text-sm leading-relaxed text-muted">{children}</div>
        {phrase !== undefined && (
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={field} className="min-w-0 break-words text-[13px] text-muted">
                Type <strong className="font-semibold text-ink">{phrase}</strong> to confirm
              </label>
              <Action
                size="small"
                tone="outline"
                aria-label="Copy confirmation text"
                disabled={busy}
                onClick={async () => {
                  if (await copy(phrase, phrase)) input.current?.focus();
                }}
              >
                <Copy size={13} aria-hidden="true" />
                {copied === phrase ? 'Copied' : 'Copy'}
              </Action>
            </div>
            <span role="status" className="sr-only">
              {copied === phrase
                ? 'Confirmation text copied.'
                : failed === phrase
                  ? 'Could not copy the confirmation text.'
                  : ''}
            </span>
            <input
              ref={input}
              id={field}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="h-10 rounded-xl border border-glass-edge bg-glass-hover px-3.5 py-0 text-sm text-ink outline-none transition-[border-color,background-color] focus:border-bad/50 focus:bg-glass-press"
            />
          </div>
        )}
        <OverlayActions>
          <Action ref={cancel} tone="quiet" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Action>
          <Action
            tone="danger"
            type="submit"
            busy={busy}
            disabled={!matches}
            className="border border-bad/50 bg-bad-soft"
          >
            {action}
          </Action>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
