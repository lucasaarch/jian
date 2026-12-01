import type { MemoryView } from '@jian/protocol';
import { useState } from 'react';
import { when } from '../../lib/format';
import { keyOf } from '../../lib/keys';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { TextareaField } from '../TextareaField';

interface Props {
  open: boolean;
  /** The one that is changed; null makes one. */
  memory: MemoryView | null;
  busy: boolean;
  onSave: (written: { key: string; content: string; expectedVersion: number }) => void;
  onOpenChange: (open: boolean) => void;
}

/** One thing an agent keeps in memory, written by a person. */
export function MemoryDialog(props: Props) {
  const title = props.memory ? 'Memory' : 'New memory';
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} title={title} closeButton={false}>
      <Form {...props} title={title} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts from the memory as it is. */
function Form({ memory, busy, title, onSave, onOpenChange }: Props & { title: string }) {
  const [typed, setTyped] = useState('');
  const [content, setContent] = useState(memory?.content ?? '');
  const key = memory?.key ?? keyOf(typed);
  const changed = content.trim() !== '' && content !== memory?.content && key !== '';

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !busy) onSave({ key, content, expectedVersion: memory?.version ?? 0 });
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight wrap-anywhere">{memory?.key ?? title}</h2>
      {memory ? null : (
        <InputField
          label="Name"
          autoFocus
          autoComplete="off"
          maxLength={100}
          placeholder="office-hours"
          hint="What it is found by: lowercase letters, numbers, hyphens and underscores."
          value={typed}
          onChange={(event) => setTyped(keyOf(event.target.value))}
        />
      )}
      <TextareaField
        label="What it remembers"
        maxLength={20_000}
        value={content}
        hint={
          memory?.expiresAt
            ? `It was to be forgotten ${when(memory.expiresAt)}. Changed, it is kept.`
            : memory
              ? undefined
              : 'It is told in every conversation of this agent, and only people change it.'
        }
        onChange={(event) => setContent(event.target.value)}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!changed || busy}>
          Save
        </Button>
      </OverlayActions>
    </form>
  );
}
