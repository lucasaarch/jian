import type { ConnectorToolView } from '@jian/protocol';
import { useState } from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';
import { Switch } from '../Switch';

interface Props {
  open: boolean;
  /** The server and the agent it is chosen for. They stay while the dialog leaves. */
  server: string;
  agent: string;
  /** What the server offers; undefined until it answered. */
  tools: ConnectorToolView[] | undefined;
  /** What the agent has now; `null` is every tool. */
  chosen: string[] | null;
  /** Why the server could not say what it offers. */
  trouble?: string;
  busy: boolean;
  onSave: (tools: string[] | null) => void;
  onOpenChange: (open: boolean) => void;
}

/** Which tools of a server one agent gets. The others are not given to it, nor told of. */
export function McpToolsDialog(props: Props) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Choose tools"
      closeButton={false}
    >
      <div className="grid grid-cols-1 gap-4 p-7">
        <header className="grid gap-0.5">
          <h2 className="text-lg font-semibold tracking-tight">Choose tools</h2>
          <p className="text-[13px] text-muted wrap-anywhere">
            What {props.agent} gets from {props.server}.
          </p>
        </header>
        {props.trouble ? (
          <p role="alert" className="text-[13px] text-bad wrap-anywhere">
            {props.trouble}
          </p>
        ) : null}
        {props.tools ? (
          <Form {...props} tools={props.tools} />
        ) : props.trouble ? null : (
          <p className="text-sm text-muted">Asking {props.server}…</p>
        )}
        {props.tools ? null : (
          <OverlayActions>
            <Button type="button" variant="ghost" onClick={() => props.onOpenChange(false)}>
              Close
            </Button>
          </OverlayActions>
        )}
      </div>
    </Dialog>
  );
}

/** Made anew when the tools arrive, so it starts from what the agent has. */
function Form({
  tools,
  chosen,
  busy,
  onSave,
  onOpenChange,
}: Props & { tools: ConnectorToolView[] }) {
  const [picked, setPicked] = useState(
    () => new Set(chosen === null ? tools.map(({ name }) => name) : chosen),
  );
  const all = tools.every(({ name }) => picked.has(name));
  const none = tools.every(({ name }) => !picked.has(name));
  const flip = (name: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(name);
    else next.delete(name);
    setPicked(next);
  };

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm">All tools</span>
        <Switch
          label="All tools"
          checked={all}
          onChange={(on) => setPicked(new Set(on ? tools.map(({ name }) => name) : []))}
        />
      </div>
      <div className="grid max-h-72 grid-cols-1 divide-y divide-glass-edge overflow-y-auto rounded-xl border border-glass-edge">
        {tools.map(({ name, description }) => (
          <div key={name} className="flex min-h-12 items-center gap-3 px-3.5 py-2">
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-sm">{name}</span>
              {description ? (
                <span className="line-clamp-2 text-xs text-muted">{description}</span>
              ) : null}
            </span>
            <Switch label={name} checked={picked.has(name)} onChange={(on) => flip(name, on)} />
          </div>
        ))}
        {tools.length === 0 ? (
          <p className="px-3.5 py-3 text-[13px] text-muted">The server offers no tools.</p>
        ) : null}
      </div>
      {none && tools.length > 0 ? (
        <p className="text-[13px] text-muted">To give none, switch the server off.</p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={busy || (none && tools.length > 0)}
          onClick={() =>
            onSave(
              all ? null : tools.filter(({ name }) => picked.has(name)).map(({ name }) => name),
            )
          }
        >
          Save
        </Button>
      </OverlayActions>
    </>
  );
}
