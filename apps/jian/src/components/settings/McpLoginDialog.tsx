import { useState } from 'react';
import { loginAnswer } from '../../lib/mcp';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';

interface Props {
  open: boolean;
  /** The server being signed in to. */
  name: string;
  busy: boolean;
  onFinish: (answer: { code: string; state: string }) => void;
  onOpenChange: (open: boolean) => void;
}

/** The last step of signing in to a server: what the browser was sent back with. */
export function McpLoginDialog(props: Props) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Sign in to ${props.name}`}
      closeButton={false}
    >
      <Form {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts empty. */
function Form({ name, busy, onFinish, onOpenChange }: Props) {
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState(false);

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        const answer = loginAnswer(typed);
        if (busy) return;
        if (answer) onFinish(answer);
        else setWrong(true);
      }}
    >
      <div className="grid gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Sign in to {name}</h2>
        <p className="text-sm leading-relaxed text-muted">
          Approve it in the browser that opened. It ends on a page that does not load: copy its
          address from the bar of the browser and paste it here.
        </p>
      </div>
      <InputField
        label="Address"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        placeholder="http://127.0.0.1:1/jian/mcp?code=…&state=…"
        error={wrong ? 'That address has no code in it.' : undefined}
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          setWrong(false);
        }}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!typed.trim() || busy}>
          {busy ? 'Trying it…' : 'Sign in'}
        </Button>
      </OverlayActions>
    </form>
  );
}
