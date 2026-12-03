import type { ConnectorToolView } from '@jian/protocol';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';
import { McpToolPicker } from './McpToolPicker';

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
          <McpToolPicker {...props} tools={props.tools} />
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
