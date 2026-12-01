import { useState } from 'react';
import { type SkillSource, sourceOf } from '../../lib/skills';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';

interface Props {
  open: boolean;
  busy: boolean;
  onImport: (source: SkillSource) => void;
  onOpenChange: (open: boolean) => void;
}

/** Asks where on GitHub the skill is. */
export function ImportSkillDialog(props: Props) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Import a skill"
      closeButton={false}
    >
      <Form {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens. */
function Form({ busy, onImport, onOpenChange }: Props) {
  const [typed, setTyped] = useState('');
  const source = sourceOf(typed);

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (source && !busy) onImport(source);
      }}
    >
      <div className="grid gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Import a skill</h2>
        <p className="text-sm leading-relaxed text-muted">
          It tells your agents what to do. Read it before you let one of them use it: none does
          until you say so.
        </p>
      </div>
      <InputField
        label="Where it is"
        autoFocus
        autoComplete="off"
        placeholder="owner/repository"
        hint="A public repository with a SKILL.md, or a link to its folder on GitHub."
        error={typed.trim() && !source ? 'That is no place on GitHub.' : undefined}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!source || busy}>
          Import
        </Button>
      </OverlayActions>
    </form>
  );
}
