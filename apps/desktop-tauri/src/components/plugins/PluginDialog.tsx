import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { PluginMark } from './PluginMark';

/** Where GitHub makes a token. A fine-grained one with read and write on the repositories it may touch. */
const TOKENS_URL = 'https://github.com/settings/personal-access-tokens/new';

interface Props {
  plugin: PluginView;
  /** What is connected for it; none when it is not. */
  account: ConnectorAccountView | undefined;
  busy: boolean;
  error: unknown;
  onConnect: (token: string) => void;
  onDisconnect: (account: ConnectorAccountView) => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * One plugin: what it gives, the tools every agent has once it is connected, and the one thing it
 * takes to connect. There is no choice of agents: a plugin is on for the whole workspace.
 */
export function PluginDialog({ plugin, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} title={plugin.name} closeButton>
      <Body plugin={plugin} {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so the field starts empty. */
function Body({ plugin, account, busy, error, onConnect, onDisconnect, onOpenChange }: Props) {
  const [token, setToken] = useState('');
  const submit = () => {
    if (token.trim() && !busy) onConnect(token.trim());
  };

  return (
    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-7">
      <header className="flex items-start gap-3">
        <PluginMark id={plugin.id} />
        <div className="grid min-w-0 gap-0.5">
          <h2 className="text-lg font-semibold tracking-tight">{plugin.name}</h2>
          <p className="text-sm leading-relaxed text-muted">{plugin.description}</p>
        </div>
      </header>

      {account ? (
        <p className="rounded-lg bg-ink/5 px-3 py-2.5 text-xs leading-relaxed text-muted">
          Connected as <span className="text-ink">{account.name}</span>. Every agent has its tools;
          no agent switches it off.
        </p>
      ) : (
        <form
          className="grid grid-cols-1 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <InputField
            label="Personal access token"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            error={error ? messageOf(error) : undefined}
            hint={
              <>
                Make one on GitHub with access to the repositories agents may use (
                <a
                  href={TOKENS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2"
                >
                  github.com/settings
                </a>
                ). It is kept in the vault and never shown again.
              </>
            }
          />
          <OverlayActions>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !token.trim()}>
              {busy ? 'Connecting…' : 'Connect'}
            </Button>
          </OverlayActions>
        </form>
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

      {/* Only a token is the page's to remove; an installation belongs to GitHub's own settings. */}
      {account?.canManage && account.kind === 'token' ? (
        <OverlayActions>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button type="button" onClick={() => onDisconnect(account)}>
            Disconnect
          </Button>
        </OverlayActions>
      ) : null}
    </div>
  );
}
