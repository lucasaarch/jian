import type { ConnectorAccountView, UpdateConnectorAccountRequest } from '@jian/protocol';
import { useState } from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';

interface Props {
  open: boolean;
  /** The server that is changed. It stays while the dialog leaves, so the words in it do too. */
  server: ConnectorAccountView | null;
  busy: boolean;
  onSave: (change: UpdateConnectorAccountRequest) => void;
  onOpenChange: (open: boolean) => void;
}

/** What a server is called. Who gets it is each agent's to say, on its own page. */
export function McpEditDialog(props: Props) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="MCP server"
      closeButton={false}
    >
      {props.server ? <Form {...props} server={props.server} /> : null}
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts from the server as it is. */
function Form({ server, busy, onSave, onOpenChange }: Props & { server: ConnectorAccountView }) {
  const [name, setName] = useState(server.name);
  const renamed = name.trim() !== server.name;
  const ready = Boolean(name.trim()) && renamed && !busy;

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSave({ name: name.trim(), scope: null });
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">MCP server</h2>
      <InputField
        label="Name"
        autoFocus
        autoComplete="off"
        maxLength={80}
        hint="Agents see its tools under this name."
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!ready}>
          Save
        </Button>
      </OverlayActions>
    </form>
  );
}
