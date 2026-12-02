import type { AgentSummary, ConnectorScopeView } from '@jian/protocol';
import { useState } from 'react';
import { emptyForm, type McpForm, requestOf, type SignIn } from '../../lib/mcp';
import type { CreateMcpServerRequest } from '../../lib/mcpServer';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { Segmented } from '../Segmented';
import { Switch } from '../Switch';
import { TextareaField } from '../TextareaField';

interface Props {
  open: boolean;
  /** The agent it is for, when it is added from the agent's page: no one else gets it. */
  only?: AgentSummary;
  /** Whether a program may be run here: not in every gateway. */
  stdio: boolean;
  busy: boolean;
  onAdd: (made: CreateMcpServerRequest) => void;
  /** The server signs people in: it is made once the person has. */
  onSignIn: (start: SignIn) => void;
  onOpenChange: (open: boolean) => void;
}

/** What it takes to reach an MCP server, and who gets it: the workspace, or the one agent. */
export function McpDialog(props: Props) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Add an MCP server"
      closeButton={false}
    >
      <Form {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts empty. */
function Form({ only, stdio, busy, onAdd, onSignIn, onOpenChange }: Props) {
  const [form, setForm] = useState<McpForm>(emptyForm);
  const [problem, setProblem] = useState<string | null>(null);
  const edit = (change: Partial<McpForm>) => {
    setForm({ ...form, ...change });
    setProblem(null);
  };
  const who: ConnectorScopeView = only ? { type: 'agents', agents: [only.id] } : { type: 'shared' };

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const made = requestOf(form, who);
        if ('problem' in made) setProblem(made.problem);
        else if ('signIn' in made) onSignIn(made.signIn);
        else onAdd(made.request);
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">Add an MCP server</h2>
      <InputField
        label="Name"
        autoFocus
        autoComplete="off"
        maxLength={80}
        placeholder="Docs"
        hint="Agents see its tools under this name."
        value={form.name}
        onChange={(event) => edit({ name: event.target.value })}
      />
      {stdio ? (
        <Segmented
          label="How it is reached"
          value={form.transport}
          options={[
            { value: 'http', label: 'Web address' },
            { value: 'stdio', label: 'Command' },
          ]}
          onChange={(transport) => edit({ transport })}
        />
      ) : null}
      {form.transport === 'http' ? (
        <>
          <InputField
            label="Address"
            type="url"
            autoComplete="off"
            placeholder="https://mcp.example.com/mcp"
            value={form.url}
            onChange={(event) => edit({ url: event.target.value })}
          />
          <div className="flex items-center justify-between gap-4">
            <span className="grid">
              <span className="text-sm">Sign in with the server's own page</span>
              <span className="text-[13px] text-muted">Otherwise it is reached with headers.</span>
            </span>
            <Switch
              label="Sign in with the server's own page"
              checked={form.oauth}
              onChange={(oauth) => edit({ oauth })}
            />
          </div>
          {form.oauth ? null : (
            <TextareaField
              label="Headers"
              spellCheck={false}
              placeholder="Authorization: Bearer …"
              hint="One a line. They are kept safe and not shown again."
              value={form.headers}
              onChange={(event) => edit({ headers: event.target.value })}
            />
          )}
        </>
      ) : (
        <>
          <InputField
            label="Command"
            autoComplete="off"
            spellCheck={false}
            placeholder="npx -y @example/mcp-server"
            hint="Run on this computer, with what is written after it."
            value={form.command}
            onChange={(event) => edit({ command: event.target.value })}
          />
          <TextareaField
            label="Variables"
            spellCheck={false}
            placeholder="API_KEY=…"
            hint="One a line. They are kept safe and not shown again."
            value={form.env}
            onChange={(event) => edit({ env: event.target.value })}
          />
        </>
      )}
      <p className="text-[13px] leading-relaxed text-muted">
        {only
          ? `Only ${only.name} gets it. If the workspace has one of the same name, ${only.name} uses this one instead.`
          : 'Every agent can get it. Each one switches it on or off for itself.'}
      </p>
      {problem ? (
        <p role="alert" className="text-[13px] text-bad">
          {problem}
        </p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Trying it…' : 'Add'}
        </Button>
      </OverlayActions>
    </form>
  );
}
