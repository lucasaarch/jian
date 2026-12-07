import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import type { BrowserPhase } from '../../hooks/useBrowserConnect';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';
import { ConnectFields } from './ConnectFields';
import { ConnectInBrowser } from './ConnectInBrowser';
import { PluginAccounts } from './PluginAccounts';
import { PluginMark } from './PluginMark';

/** Connecting with the plugin's fields, filled in here. */
export interface FieldsConnect {
  busy: boolean;
  error: unknown;
  onConnect: (settings: Record<string, string>) => void;
}

/** Connecting on the plugin's service's own page, in the person's browser. */
export interface BrowserConnect {
  phase: BrowserPhase;
  /** The accounts there before are known, so a new one can be told from them. */
  ready: boolean;
  starting: boolean;
  error: unknown;
  onStart: () => void;
  onReopen: () => void;
  onCancel: () => void;
}

interface Props {
  plugin: PluginView;
  /** What it is connected as for every agent; empty when it is not. */
  accounts: ConnectorAccountView[];
  fields: FieldsConnect;
  browser: BrowserConnect;
  onDisconnect: (account: ConnectorAccountView) => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * One plugin: what it gives, the tools every agent has once it is connected, and what it takes to
 * connect, which the plugin itself says. There is no choice of agents: a plugin is on for the
 * whole workspace.
 */
export function PluginDialog({ plugin, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} title={plugin.name} closeButton>
      <Body plugin={plugin} {...props} />
    </Dialog>
  );
}

function Body({ plugin, accounts, fields, browser, onDisconnect, onOpenChange }: Props) {
  const connected = accounts.length > 0;
  const close = () => onOpenChange(false);

  return (
    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-7">
      <header className="flex items-start gap-3">
        <PluginMark id={plugin.id} />
        <div className="grid min-w-0 gap-0.5">
          <h2 className="text-lg font-semibold tracking-tight">{plugin.name}</h2>
          <p className="text-sm leading-relaxed text-muted">{plugin.description}</p>
        </div>
      </header>

      {connected ? (
        <PluginAccounts plugin={plugin.name} accounts={accounts} onDisconnect={onDisconnect} />
      ) : null}
      {plugin.connectMode === 'browser' ? (
        <ConnectInBrowser name={plugin.name} again={connected} onClose={close} {...browser} />
      ) : connected ? null : (
        <ConnectFields plugin={plugin} onCancel={close} {...fields} />
      )}

      <section aria-label="Tools" className="grid grid-cols-1 gap-2">
        <h3 className="text-sm font-medium">
          Tools <span className="text-muted">({plugin.tools.length})</span>
        </h3>
        <ul className="grid max-h-64 grid-cols-1 divide-y divide-glass-edge overflow-y-auto rounded-2xl border border-glass-edge">
          {plugin.tools.map((tool) => (
            <li key={tool.name} className="grid gap-0.5 px-4 py-2.5">
              <span className="flex items-center gap-2 text-[13px]">
                <code className="font-mono">{tool.name}</code>
                {tool.readOnly ? <span className="text-[11px] text-muted">Read only</span> : null}
              </span>
              <span className="text-xs leading-relaxed text-muted">{tool.description}</span>
            </li>
          ))}
        </ul>
      </section>

      {connected && plugin.connectMode === 'fields' ? (
        <OverlayActions>
          <Button type="button" variant="ghost" onClick={close}>
            Close
          </Button>
        </OverlayActions>
      ) : null}
    </div>
  );
}
