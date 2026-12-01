import { Pencil, Trash2 } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { ActionMenu } from '../ActionMenu';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { GrowingTextarea } from '../GrowingTextarea';

/** What a message says is in. */
const wide =
  'w-fit max-w-full rounded-3xl bg-glass-press px-4 py-2 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]';

/** The same, where it is what limits itself. */
export const bubble = `${wide} justify-self-end max-w-[85%]!`;

/** What the person wrote, which they may write again or take back while nobody works on it. */
export function OwnMessage({
  text,
  edited,
  canEdit,
  canDelete,
  agentName,
  onEdit,
  onDelete,
  children,
}: {
  text: string;
  edited: boolean;
  canEdit: boolean;
  canDelete: boolean;
  agentName: string;
  onEdit: (text: string) => Promise<unknown>;
  onDelete: () => Promise<unknown>;
  /** Its files, over what it says. */
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const editing = draft !== null;
  const next = draft?.trim() ?? '';

  useEffect(() => {
    const box = field.current;
    if (!editing || !box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [editing]);

  // What failed stays as it was, and is said by whoever did it.
  const act = async (work: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    try {
      await work();
      after();
    } catch {
    } finally {
      setBusy(false);
    }
  };
  const close = () => setDraft(null);
  const save = () => {
    if (busy || !next) return;
    if (next === text) return close();
    void act(() => onEdit(next), close);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    // As where it was written: a touch keyboard has no Shift to hold.
    if (event.key !== 'Enter' || event.shiftKey || window.matchMedia('(pointer: coarse)').matches)
      return;
    event.preventDefault();
    save();
  };

  if (draft !== null)
    return (
      <form
        className="grid w-full max-w-[85%] grid-cols-1 gap-2 justify-self-end rounded-3xl border border-ink/18 bg-glass-press p-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <GrowingTextarea
          ref={field}
          aria-label="Edit message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          className="max-h-72 min-h-8 w-full resize-none bg-transparent px-1 text-[15px] leading-relaxed outline-none"
        />
        <div className="flex justify-end gap-1">
          <Button type="button" size="sm" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={busy || !next}>
            Save
          </Button>
        </div>
      </form>
    );

  const actions = [
    ...(canEdit && text ? [{ label: 'Edit', icon: Pencil, onSelect: () => setDraft(text) }] : []),
    ...(canDelete
      ? [{ label: 'Delete', icon: Trash2, danger: true, onSelect: () => setAsking(true) }]
      : []),
  ];
  const menu = (place: string) =>
    actions.length > 0 ? (
      <span
        className={`rounded-full opacity-0 transition-opacity group-focus-within/own:opacity-100 group-hover/own:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100 ${place}`}
      >
        <ActionMenu label="More about this message" actions={actions} />
      </span>
    ) : null;
  return (
    <div className="group/own grid min-w-0 grid-cols-1 justify-items-end gap-1.5">
      {children ? (
        <div className="relative max-w-[85%] min-w-0">
          {children}
          {/* With nothing said it has no line to be on. The right end of the first one always has a
              file, however many there are. */}
          {text ? null : menu('absolute top-2 right-2 bg-canvas/75')}
        </div>
      ) : null}
      {text ? (
        <div className="flex max-w-[calc(85%+2.25rem)] min-w-0 items-center justify-end gap-1">
          {menu('')}
          <p className={wide}>{text}</p>
        </div>
      ) : null}
      {edited ? <p className="pr-3 text-right text-[11px] text-muted">Edited</p> : null}
      <ConfirmDialog
        open={asking}
        title="Delete this message?"
        text={`${agentName} no longer reads it. What was already answered, summarized or remembered of it stays.`}
        action="Delete"
        busy={busy}
        onOpenChange={setAsking}
        onConfirm={() => void act(onDelete, () => setAsking(false))}
      />
    </div>
  );
}
