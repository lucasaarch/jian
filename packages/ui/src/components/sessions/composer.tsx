'use client';

import { ArrowUp, FileText, LoaderCircle, Paperclip, Square, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { HoverTip } from '../../kit/info-tip';
import type { MediaUpload } from '../../lib/api';
import { classify, MAX_MESSAGE_MEDIA, PASTE_AS_FILE_CHARS } from '../../lib/attachments';
import { useRecorder } from '../../lib/recorder';
import { type Attachment, useAttached, useDrafts } from '../../lib/stores/drafts';
import { releaseFiles, uploadOnce } from '../../lib/stores/outbox';
import { countUsage } from '../../lib/usage';
import { AudioPlayer } from '../ui';
import { revealCaret } from './caret';
import { listBreak } from './list-break';
import { size } from './media';
import { ComposerNotice } from './trouble';

/** The files of a composer that keeps no draft, which go with it. */
const NONE: Attachment[] = [];

/**
 * The owner's side of the gateway conversation. Each file uploads the moment it is attached,
 * unless it is a new chat's, and sending hands the words and the files, uploaded or not, to
 * `send`, which draws the message at once and finishes the upload behind it. Enter sends and
 * Shift+Enter breaks the line.
 */
export function Composer({
  draftKey,
  name,
  upload,
  send,
  onSent,
  placeholder,
  draft = false,
  locked = false,
  modelControl,
  above,
  status,
  replyTo,
  onCancelReply,
  stop,
  focusOnMount = false,
}: {
  name: string;
  upload: (file: MediaUpload) => Promise<{ id: string }>;
  /** Where what is being written is kept until it is sent, across pages and restarts. */
  draftKey?: string;
  /** Takes the files as they are, still uploading or not yet uploaded, and owns them from then. */
  send: (text: string, files: Attachment[], replyToId?: string) => Promise<unknown>;
  replyTo?: { id: string; content: string };
  onCancelReply?: () => void;
  onSent: () => void;
  placeholder?: string;
  draft?: boolean;
  locked?: boolean;
  modelControl?: ReactNode;
  /** Lined up with the box, directly over it: what a new chat chooses before it starts. */
  above?: ReactNode;
  /** Where the conversation's objective and listeners stand, at the end of the row above it. */
  status?: ReactNode;
  /**
   * Stops the turn at work, offered only while one is. Words in the box still go to it as they
   * would, so the button stops only when there is nothing to send.
   */
  stop?: () => Promise<unknown>;
  /** Focus when entering a new chat or thread, without repeating on ordinary renders. */
  focusOnMount?: boolean;
}) {
  const [text, setText] = useState(() =>
    draftKey ? (useDrafts.getState().texts[draftKey] ?? '') : '',
  );
  const write = (next: string) => {
    setText(next);
    if (draftKey) useDrafts.getState().write(draftKey, next);
  };
  const [own, setOwn] = useState<Attachment[]>(NONE);
  const kept = useAttached((state) => (draftKey ? state.files[draftKey] : undefined));
  const attachments = draftKey ? (kept ?? NONE) : own;
  // By the key, not the component: an upload that ends after the owner left lands in the draft.
  const setAttachments = (next: (files: Attachment[]) => Attachment[]) => {
    if (draftKey) useAttached.getState().change(draftKey, next);
    else setOwn(next);
  };
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<{ title: string; detail: string }>();
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const still = useReducedMotion();
  useEffect(() => {
    if (replyTo) editor.current?.focus();
  }, [replyTo]);
  // A request begun elsewhere for this draft, as the Inspector's Create something new: taken in
  // once, with the caret after it, for the owner to finish and send.
  const begun = useDrafts((state) =>
    draftKey && state.begun?.key === draftKey ? state.begun : undefined,
  );
  useEffect(() => {
    if (!begun) return;
    useDrafts.setState({ begun: undefined });
    setText(begun.text);
    requestAnimationFrame(() => {
      const field = editor.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      revealCaret(field);
    });
  }, [begun]);
  const recorder = useRecorder();
  const focusedOnEntry = useRef(false);
  useEffect(() => {
    if (!focusOnMount || recorder.recording || focusedOnEntry.current) return;
    const frame = requestAnimationFrame(() => {
      focusedOnEntry.current = true;
      editor.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnMount, recorder.recording]);
  const pastes = useRef(0);
  // Local previews hold memory until released. Without a draft the last ones go with the
  // composer; a draft's stay with its files, which the draft releases.
  const previews = useRef(new Set<string>());
  const keeps = useRef(Boolean(draftKey));
  useEffect(
    () => () => {
      if (keeps.current) return;
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const patch = (key: string, change: Partial<Attachment>) =>
    setAttachments((list) =>
      list.map((item) => (item.key === key ? { ...item, ...change } : item)),
    );

  const attach = (files: File[], voice = false) => {
    const room = MAX_MESSAGE_MEDIA - attachments.length;
    const problems: string[] = [];

    if (files.length > room) problems.push(`A message carries at most ${MAX_MESSAGE_MEDIA} files.`);

    const added = files.slice(0, Math.max(room, 0)).flatMap((file) => {
      const verdict = classify(file);

      if ('error' in verdict) {
        problems.push(verdict.error);
        return [];
      }

      const preview = verdict.kind === 'document' ? undefined : URL.createObjectURL(file);
      const item: Attachment = {
        key: crypto.randomUUID(),
        name: file.name,
        kind: verdict.kind,
        bytes: file.size,
        state: draft ? 'ready' : 'uploading',
        ...(preview ? { preview } : {}),
        // Kept in both modes: the message that takes the file may have to upload it again.
        file,
        mimeType: verdict.mimeType as MediaUpload['mimeType'],
        ...(voice ? { voice: true } : {}),
      };

      if (preview) previews.current.add(preview);
      if (!draft) {
        uploadOnce(item, upload)
          .then((id) => patch(item.key, { state: 'ready', id }))
          .catch(() => patch(item.key, { state: 'failed' }));
      }

      return [item];
    });

    setError(
      problems.length ? { title: 'Attachment error', detail: problems.join(' ') } : undefined,
    );
    setAttachments((list) => [...list, ...added]);
    if (added.length) countUsage(voice ? 'voice_note_recorded' : 'attachment_added');
  };

  const remove = (key: string) =>
    setAttachments((list) =>
      list.filter((item) => {
        if (item.key !== key) return true;
        releaseFiles([item]);
        if (item.preview) previews.current.delete(item.preview);
        return false;
      }),
    );

  // Every file goes, the uploading and the failed too: the upload ends, or is tried again,
  // behind the message's bubble, where a failure can be seen and retried.
  const canSend =
    !locked && !sending && !recorder.recording && Boolean(text.trim() || attachments.length);

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setError(undefined);
    try {
      if (replyTo) await send(text.trim(), attachments, replyTo.id);
      else await send(text.trim(), attachments);
      onCancelReply?.();
      countUsage('message_sent');
      // The files are the message's now, previews included.
      previews.current.clear();
      write('');
      setAttachments(() => []);
      onSent();
    } catch (failure) {
      setError({
        title: 'This message was not sent',
        detail: failure instanceof Error ? failure.message : 'Try sending it again.',
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="composer relative grid px-[var(--composer-inset,0.75rem)] pb-[var(--composer-inset,0.75rem)] pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onDragOver={(event) => {
        if (locked || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (locked || !event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragging(false);
        attach([...event.dataTransfer.files]);
      }}
    >
      <div className="composer-overlays">
        {error && <ComposerNotice {...error} onClose={() => setError(undefined)} />}
        {above}
        {status && <div className="composer-context">{status}</div>}
        <AnimatePresence initial={false}>
          {replyTo && (
            <motion.div
              key="reply"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: still ? 0 : 0.18, ease: 'easeOut' }}
            >
              <ComposerNotice
                kind="reply"
                title={`Replying to ${name}`}
                detail={
                  replyTo.content.replace(/\[Attached media: [0-9a-f-]{36}\]/g, '').slice(0, 300) ||
                  'Attachment'
                }
                onClose={onCancelReply}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <div
        inert={locked}
        className="composer-box glass-surface grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 rounded-lg p-2.5 data-[dragging=true]:border-dashed data-[dragging=true]:border-accent"
        data-dragging={dragging}
      >
        {attachments.length > 0 && (
          <ul className="composer-attachments" aria-label="Attachments">
            {attachments.map((item) => (
              <li key={item.key} className={`attachment ${item.kind}`} data-state={item.state}>
                {item.kind === 'image' && item.preview ? (
                  <img src={item.preview} alt={item.name} />
                ) : item.kind === 'audio' && item.preview ? (
                  <AudioPlayer src={item.preview} label={item.name} />
                ) : (
                  <span className="attachment-file">
                    <span className="file-icon" aria-hidden="true">
                      <FileText size={16} />
                    </span>
                    <span className="file-text">
                      <strong>{item.name}</strong>
                      <small>{item.state === 'failed' ? 'Upload failed' : size(item.bytes)}</small>
                    </span>
                  </span>
                )}
                {item.state === 'uploading' && (
                  <span
                    className="attachment-busy"
                    role="status"
                    aria-label={`Uploading ${item.name}`}
                  >
                    <span className="spin">
                      <LoaderCircle size={16} />
                    </span>
                  </span>
                )}
                <button
                  type="button"
                  className="attachment-remove"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => remove(item.key)}
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {recorder.recording ? (
          <div className="composer-recording" role="status">
            <span className="recording-dot" aria-hidden="true" />
            Recording a voice note
          </div>
        ) : (
          <textarea
            ref={editor}
            aria-label={`Message to ${name}`}
            placeholder={placeholder ?? 'Ask anything'}
            rows={1}
            maxLength={8000}
            value={text}
            onChange={(event) => write(event.target.value)}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];

              if (files.length) {
                event.preventDefault();
                attach(files);
                return;
              }

              const pasted = event.clipboardData.getData('text/plain');

              if (pasted.length > PASTE_AS_FILE_CHARS) {
                event.preventDefault();
                pastes.current += 1;
                attach([
                  new File(
                    [pasted],
                    pastes.current === 1
                      ? 'Pasted Content.txt'
                      : `Pasted Content ${pastes.current}.txt`,
                    { type: 'text/plain' },
                  ),
                ]);
              }
            }}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                event.shiftKey &&
                !event.nativeEvent.isComposing &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey
              ) {
                const field = event.currentTarget;
                const next = listBreak(text, field.selectionStart, field.selectionEnd);
                if (next && next.text.length <= field.maxLength) {
                  event.preventDefault();
                  write(next.text);
                  // After the render has grown the field, and the caret moved by code is not
                  // scrolled to by the browser.
                  requestAnimationFrame(() => {
                    field.setSelectionRange(next.caret, next.caret);
                    revealCaret(field);
                  });
                }
                return;
              }
              // A touch keyboard has no Shift to hold, so there Return breaks the line and the
              // button sends.
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                !window.matchMedia?.('(pointer: coarse)').matches
              ) {
                event.preventDefault();
                void submit();
              }
            }}
          />
        )}
        <div className="flex min-w-0 items-center gap-1.5">
          {recorder.recording ? (
            <button
              type="button"
              className="grid size-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              aria-label="Discard the recording"
              onClick={recorder.cancel}
            >
              <Trash2 size={16} />
            </button>
          ) : (
            <>
              <button
                type="button"
                className="grid size-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                aria-label="Attach files"
                onClick={() => picker.current?.click()}
              >
                <Paperclip size={16} strokeWidth={1.6} aria-hidden="true" />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  attach([...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
            </>
          )}
          {/* Beside the other way to add to a message; recording, it grows to its left. */}
          <span className="min-w-0 grow" aria-hidden="true" />
          {modelControl}
          {stop && !sending && !text.trim() && attachments.length === 0 && !recorder.recording ? (
            <HoverTip tip="Stop the agent">
              <button
                type="button"
                className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-on-accent transition-colors enabled:hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-glass-hover disabled:text-muted"
                aria-label="Stop the agent"
                disabled={stopping}
                onClick={async () => {
                  setStopping(true);
                  setError(undefined);
                  try {
                    await stop();
                  } catch (failure) {
                    setError({
                      title: 'The agent could not be stopped',
                      detail: failure instanceof Error ? failure.message : 'Try stopping it again.',
                    });
                  } finally {
                    setStopping(false);
                  }
                }}
              >
                <Square size={12} fill="currentColor" aria-hidden="true" />
              </button>
            </HoverTip>
          ) : (
            <button
              type="submit"
              className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-on-accent transition-colors enabled:hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-glass-hover disabled:text-muted"
              aria-label="Send"
              disabled={!canSend}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
