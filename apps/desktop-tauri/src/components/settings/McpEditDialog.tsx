import type {
  AgentSummary,
  ConnectorAccountView,
  ConnectorScopeView,
  UpdateConnectorAccountRequest,
} from '@jian/protocol';
import { useState } from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { McpScopeField } from './McpScopeField';

interface Props {
  open: boolean;
  /** The server that is changed. It stays while the dialog leaves, so the words in it do too. */
  server: ConnectorAccountView | null;
  agents: AgentSummary[];
  busy: boolean;
  onSave: (change: UpdateConnectorAccountRequest) => void;
  onOpenChange: (open: boolean) => void;
}

const sameAs = (a: ConnectorScopeView, b: ConnectorScopeView) =>
  a.type === b.type &&
  (a.type === 'shared' ||
    (b.type === 'agents' &&
      a.agents.length === b.agents.length &&
      a.agents.every((id) => b.agents.includes(id))));

/** What a server is called, and who gets it. */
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
function Form({
  server,
  agents,
  busy,
  onSave,
  onOpenChange,
}: Props & { server: ConnectorAccountView }) {
  const [name, setName] = useState(server.name);
  const [scope, setScope] = useState<ConnectorScopeView>(server.scope);
  const renamed = name.trim() !== server.name;
  const moved = !sameAs(scope, server.scope);
  const nobody = scope.type === 'agents' && scope.agents.length === 0;

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim() || nobody || busy || !(renamed || moved)) return;
        onSave({ name: renamed ? name.trim() : null, scope: moved ? scope : null });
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
      <McpScopeField agents={agents} scope={scope} onChange={setScope} />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={!name.trim() || nobody || busy || !(renamed || moved)}
        >
          Save
        </Button>
      </OverlayActions>
    </form>
  );
}
