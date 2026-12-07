import type { PluginView } from '@jian/protocol';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { Button } from '../Button';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';

/** What a plugin asks for to connect, in its own fields; made anew each time, so they start empty. */
export function ConnectFields({
  plugin,
  busy,
  error,
  onConnect,
  onCancel,
}: {
  plugin: PluginView;
  busy: boolean;
  error: unknown;
  /** What the plugin's fields were filled with, by key. */
  onConnect: (settings: Record<string, string>) => void;
  onCancel: () => void;
}) {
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
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !ready}>
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
      </OverlayActions>
    </form>
  );
}
