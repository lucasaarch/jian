import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { PluginMark } from './PluginMark';

interface Props {
  plugin: PluginView;
  /** What is connected for it; none when it is not. */
  account: ConnectorAccountView | undefined;
  busy: boolean;
  error: unknown;
  /**
   * What the plugin's fields were filled with, by key. A plugin with no fields signs in on its
   * service's page instead, which the caller opens.
   */
  onConnect: (settings: Record<string, string>) => void;
  onDisconnect: (account: ConnectorAccountView) => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * One plugin: what it gives, the tools every agent has once it is connected, and what it takes to
 * connect, which the plugin itself says. Connected, it is on for every agent; each agent's settings
 * may turn it off for that agent.
 */
export function PluginDialog({ plugin, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} title={plugin.name} closeButton>
      <Body plugin={plugin} {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so the fields start empty. */
function Body({ plugin, account, busy, error, onConnect, onDisconnect, onOpenChange }: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = plugin.connectFields.every(
    ({ key, optional }) => optional || (values[key] ?? '').trim(),
  );
  const submit = () => {
    if (!ready || busy) return;
    onConnect(
      Object.fromEntries(
        plugin.connectFields.flatMap(({ key }) => {
          const value = (values[key] ?? '').trim();
          return value ? [[key, value]] : [];
        }),
      ),
    );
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
          Connected as <span className="text-ink">{account.name}</span>. Every agent has its tools,
          unless it is turned off in that agent's settings, under Plugins.
        </p>
      ) : (
        <form
          className="grid grid-cols-1 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {plugin.connectFields.map((field, at) => (
            <InputField
              key={field.key}
              label={field.label}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              value={values[field.key] ?? ''}
              onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
              error={at === 0 && error ? messageOf(error) : undefined}
              hint={
                <>
                  {field.help}
                  {field.helpUrl ? (
                    <>
                      {' '}
                      <a
                        href={field.helpUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2"
                      >
                        {new URL(field.helpUrl).host}
                      </a>
                    </>
                  ) : null}
                </>
              }
            />
          ))}
          {plugin.connectFields.length === 0 ? (
            <>
              <p className="text-sm leading-relaxed text-muted">
                Connecting opens {plugin.name} in your browser, where you approve it.
              </p>
              {error ? (
                <p role="alert" className="text-xs leading-snug text-bad wrap-anywhere">
                  {messageOf(error)}
                </p>
              ) : null}
            </>
          ) : null}
          <OverlayActions>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !ready}>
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

      {account ? (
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
