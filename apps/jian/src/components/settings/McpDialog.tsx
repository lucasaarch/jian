import type { AgentSummary } from '@jian/protocol';
import { useState } from 'react';
import { emptyForm, formOf, isValid, type McpForm, problemsOf, signature } from '../../lib/mcpForm';
import type { McpServerView } from '../../lib/mcpServer';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { Segmented } from '../Segmented';
import { McpEntries } from './McpEntries';

interface Props {
  open: boolean;
  /** The server that is changed; none to add one. It stays while the dialog leaves. */
  server?: McpServerView | null;
  /** A server to change that the gateway has not described yet. */
  loading?: boolean;
  /** The agent it is for, when it is added from the agent's page: no one else gets it. */
  only?: AgentSummary;
  /** Whether a program may be run here: not in every gateway. */
  stdio: boolean;
  busy: boolean;
  /** Why the gateway refused, to be read where the person is typing. */
  error?: string;
  onSubmit: (form: McpForm) => void;
  /** The person went on typing: what was said of the last try no longer holds. */
  onDirty: () => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * What it takes to reach an MCP server, and who gets it: the workspace, or the one agent. The same
 * dialog adds a server and changes one, so a change has all that an addition has.
 */
export function McpDialog(props: Props) {
  const editing = props.server !== undefined;
  const title = editing ? 'Edit MCP server' : 'Add an MCP server';
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} title={title} closeButton={false}>
      {props.server ? (
        <Form {...props} title={title} initial={formOf(props.server)} />
      ) : editing ? (
        <div className="grid gap-4 p-7">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          <p className="text-sm text-muted">Reading the server…</p>
        </div>
      ) : (
        <Form {...props} title={title} initial={emptyForm()} />
      )}
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts from the server, or empty. */
function Form({
  title,
  initial,
  server,
  only,
  stdio,
  busy,
  error,
  onSubmit,
  onDirty,
  onOpenChange,
}: Props & { title: string; initial: McpForm }) {
  const [form, setForm] = useState<McpForm>(initial);
  // A field's problem is told once the person has been in it, or tried to go on.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const editing = server !== undefined;
  const problems = problemsOf(form);
  const changed = !editing || signature(form) !== signature(initial);
  const ready = isValid(form) && changed && !busy;
  const touch = (...names: string[]) => setTouched(new Set([...touched, ...names]));
  const edit = (change: Partial<McpForm>, ...fields: string[]) => {
    setForm({ ...form, ...change });
    onDirty();
    if (fields.length) touch(...fields);
  };
  const said = (field: keyof typeof problems) => (touched.has(field) ? problems[field] : undefined);

  return (
    <form
      noValidate
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!isValid(form)) return touch(...Object.keys(problems));
        if (changed) onSubmit(form);
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {/* The buttons are in the footer, outside the form: this is what Enter presses. */}
      <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      <InputField
        label="Name"
        autoFocus
        autoComplete="off"
        maxLength={80}
        placeholder="Docs"
        hint="Agents see its tools under this name."
        error={said('name')}
        value={form.name}
        onBlur={() => touch('name')}
        onChange={(event) => edit({ name: event.target.value }, 'name')}
      />
      {stdio && !editing ? (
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
            spellCheck={false}
            placeholder="https://mcp.example.com/mcp"
            error={said('url')}
            value={form.url}
            onBlur={() => touch('url')}
            onChange={(event) => edit({ url: event.target.value }, 'url')}
          />
          <Segmented
            label="Authentication"
            value={form.auth}
            options={[
              { value: 'none', label: 'None' },
              { value: 'oauth', label: 'OAuth' },
              { value: 'headers', label: 'Headers' },
            ]}
            onChange={(auth) => edit({ auth })}
          />
          {form.auth === 'oauth' ? (
            <InputField
              label="Client ID (optional)"
              autoComplete="off"
              spellCheck={false}
              hint="Only for a server that cannot register one by itself. You sign in on the server's own page."
              value={form.clientId}
              onChange={(event) => edit({ clientId: event.target.value })}
            />
          ) : null}
          {form.auth === 'headers' ? (
            <McpEntries
              label="Headers"
              noun="header"
              nameLabel="Name"
              namePlaceholder="Authorization"
              entries={form.headers}
              error={touched.has('headers') ? problems.headers : undefined}
              onChange={(headers) => edit({ headers }, 'headers')}
            />
          ) : null}
        </>
      ) : (
        <>
          <InputField
            label="Command"
            autoComplete="off"
            spellCheck={false}
            placeholder="npx -y @example/mcp-server"
            hint="Run on this computer, with what is written after it."
            error={said('command')}
            value={form.command}
            onBlur={() => touch('command')}
            onChange={(event) => edit({ command: event.target.value }, 'command')}
          />
          <McpEntries
            label="Environment variables"
            noun="variable"
            nameLabel="Name"
            namePlaceholder="API_KEY"
            entries={form.env}
            error={touched.has('env') ? problems.env : undefined}
            onChange={(env) => edit({ env }, 'env')}
          />
        </>
      )}
      {form.auth !== 'none' || form.env.length > 0 ? (
        <p className="text-[13px] leading-relaxed text-muted">
          Values are kept safe and are not shown again. Leave a saved one alone to keep it.
        </p>
      ) : null}
      {only && !editing ? (
        <p className="text-[13px] leading-relaxed text-muted">
          {`Only ${only.name} gets it. If the workspace has one of the same name, ${only.name} uses this one instead.`}
        </p>
      ) : null}
      {!editing && !only ? (
        <p className="text-[13px] leading-relaxed text-muted">
          Every agent can get it. Each one switches it on or off for itself.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-bad wrap-anywhere">
          {error}
        </p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!ready}>
          {busy ? (editing ? 'Saving…' : 'Trying it…') : editing ? 'Save' : 'Add'}
        </Button>
      </OverlayActions>
    </form>
  );
}
