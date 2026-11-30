import { useState } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { InputField } from './InputField';
import { OverlayActions } from './Overlay';

interface RenameDialogProps {
  open: boolean;
  title: string;
  /** What it is called now. */
  name: string;
  placeholder?: string;
  maxLength: number;
  /** What the button does, as it says it. */
  action?: string;
  busy?: boolean;
  onRename: (name: string) => void;
  onOpenChange: (open: boolean) => void;
}

/** Asks what something is to be called. */
export function RenameDialog(props: RenameDialogProps) {
  const { open, title, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} closeButton={false}>
      <NameForm {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts from the name as it is. */
function NameForm({
  title,
  name,
  placeholder,
  maxLength,
  action = 'Rename',
  busy = false,
  onRename,
  onOpenChange,
}: RenameDialogProps) {
  const [typed, setTyped] = useState(name);
  const wanted = typed.trim();

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (!wanted || busy) return;
        if (wanted === name) onOpenChange(false);
        else onRename(wanted);
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <InputField
        label="Name"
        autoFocus
        autoComplete="off"
        placeholder={placeholder}
        maxLength={maxLength}
        value={typed}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTyped(event.target.value)}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!wanted || busy}>
          {action}
        </Button>
      </OverlayActions>
    </form>
  );
}
