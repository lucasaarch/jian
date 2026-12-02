import { useState } from 'react';
import { isRepositoryUrl, type SkillSource } from '../../lib/skills';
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

/** Asks where the skill is: a git repository, a place in it and a ref. */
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
  const [url, setUrl] = useState('');
  const [path, setPath] = useState('');
  const [reference, setReference] = useState('');
  const valid = isRepositoryUrl(url);
  const source: SkillSource = {
    url: url.trim(),
    path: path.trim() || null,
    reference: reference.trim() || null,
  };

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !busy) onImport(source);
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
        label="Repository"
        autoFocus
        autoComplete="off"
        placeholder="https://git.example.com/team/skills.git"
        hint="The https address of a git repository, on any host."
        error={url.trim() && !valid ? 'That is not an https:// address.' : undefined}
        value={url}
        onChange={(event) => setUrl(event.target.value)}
      />
      <InputField
        label="Folder"
        autoComplete="off"
        placeholder="writing/changelog"
        hint="Where the SKILL.md is in it. Leave it empty for the root."
        value={path}
        onChange={(event) => setPath(event.target.value)}
      />
      <InputField
        label="Branch, tag or commit"
        autoComplete="off"
        placeholder="main"
        hint="Leave it empty for the default branch."
        value={reference}
        onChange={(event) => setReference(event.target.value)}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!valid || busy}>
          Import
        </Button>
      </OverlayActions>
    </form>
  );
}
