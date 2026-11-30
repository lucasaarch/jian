import type { ObjectiveView } from '@jian/protocol';
import { type FormEvent, useState } from 'react';
import { Button } from '../Button';
import { GrowingTextarea } from '../GrowingTextarea';
import { Nothing, quiet, Section } from './Section';

const states: Record<ObjectiveView['state'], string> = {
  open: 'Going on until it is met',
  blocked: 'Stopped: it needs you',
  done: 'Met',
  cancelled: 'Dropped',
};

/** What the agent keeps at in this conversation, turn after turn, until it is met. */
export function Objective({
  objective,
  onSet,
  onDrop,
}: {
  objective: ObjectiveView | null;
  onSet: (text: string) => Promise<unknown>;
  onDrop: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const live = objective?.state === 'open' || objective?.state === 'blocked';
  const text = draft?.trim() ?? '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text || saving) return;
    setSaving(true);
    // What was written stays there when it could not be set.
    await onSet(text).then(
      () => setDraft(null),
      () => {},
    );
    setSaving(false);
  };

  return (
    <Section
      title="Objective"
      action={
        draft !== null ? null : (
          <span className="flex">
            {live ? (
              <button type="button" className={quiet} onClick={onDrop}>
                Drop
              </button>
            ) : null}
            <button
              type="button"
              className={quiet}
              onClick={() => setDraft(live ? (objective?.text ?? '') : '')}
            >
              {live ? 'Change' : 'Set'}
            </button>
          </span>
        )
      }
    >
      {draft !== null ? (
        <form onSubmit={submit} className="grid grid-cols-1 gap-2">
          <GrowingTextarea
            aria-label="Objective"
            placeholder="What should it keep working on until it is done?"
            value={draft}
            maxLength={2000}
            onChange={(event) => setDraft(event.target.value)}
            className="max-h-48 min-h-16 w-full resize-none rounded-2xl border border-glass-edge bg-glass-hover px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-muted focus:border-ink/25"
          />
          <div className="flex justify-end gap-1">
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={!text || saving}>
              Start
            </Button>
          </div>
        </form>
      ) : objective ? (
        <>
          <p
            className={`text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${live ? '' : 'text-muted'}`}
          >
            {objective.text}
          </p>
          <p
            className={`text-xs leading-relaxed ${objective.state === 'blocked' ? 'text-bad' : 'text-muted'}`}
          >
            {states[objective.state]}
            {objective.note ? `. ${objective.note}` : ''}
          </p>
        </>
      ) : (
        <Nothing>None. It answers, and waits for you.</Nothing>
      )}
    </Section>
  );
}
