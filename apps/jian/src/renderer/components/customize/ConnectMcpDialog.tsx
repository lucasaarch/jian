import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { type McpCapabilities, mcpApi } from '../../api/mcp';
import { Button } from '../ui/Button';
import { fieldClassName } from '../ui/fieldStyle';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { Select } from '../ui/Select';

type Transport = 'http' | 'stdio';
type AuthMethod = 'none' | 'headers' | 'oauth';

function field(form: FormData, name: string) {
  return String(form.get(name) ?? '').trim();
}

function stringArray(value: string): string[] | undefined {
  if (!value) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Enter the arguments as a JSON array of strings.');
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string'))
    throw new Error('Enter the arguments as a JSON array of strings.');
  return parsed;
}

function keyValues(value: string, label: string): Record<string, string> | undefined {
  if (!value) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`Enter ${label} as a JSON object with string values.`);
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((item) => typeof item === 'string')
  )
    throw new Error(`Enter ${label} as a JSON object with string values.`);
  return parsed as Record<string, string>;
}

function JsonField({
  label,
  name,
  placeholder,
  required,
}: {
  label: string;
  name: string;
  placeholder: string;
  required?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        required={required}
        rows={2}
        maxLength={8192}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        className={`${fieldClassName} resize-y py-2 font-mono`}
      />
    </div>
  );
}

export function ConnectMcpDialog({
  gatewayId,
  capabilities,
  open,
  onClose,
  onExitComplete,
  onConnected,
}: {
  gatewayId: string;
  capabilities: McpCapabilities;
  open: boolean;
  onClose: () => void;
  onExitComplete: () => void;
  onConnected: () => Promise<void>;
}) {
  const formId = useId();
  const work = useRef<AbortController | undefined>(undefined);
  const [transport, setTransport] = useState<Transport>('http');
  const [auth, setAuth] = useState<AuthMethod>(
    capabilities.httpAuthenticationRequired ? 'headers' : 'none',
  );
  const [authorizing, setAuthorizing] = useState(false);

  useEffect(() => {
    if (!open) work.current?.abort();
    return () => work.current?.abort();
  }, [open]);

  const connect = useMutation({
    mutationFn: async ({ form, signal }: { form: FormData; signal: AbortSignal }) => {
      const name = field(form, 'name');
      if (transport === 'stdio') {
        await mcpApi.connect(
          gatewayId,
          {
            name,
            command: field(form, 'command'),
            args: stringArray(field(form, 'args')),
            cwd: field(form, 'cwd') || undefined,
            env: keyValues(field(form, 'env'), 'environment variables'),
          },
          signal,
        );
        return;
      }

      const url = field(form, 'url');
      if (auth !== 'oauth') {
        await mcpApi.connect(
          gatewayId,
          { name, url, headers: keyValues(field(form, 'headers'), 'HTTP headers') },
          signal,
        );
        return;
      }

      const bridge = window.jian?.mcpOAuth;
      if (!bridge) throw new Error('OAuth is available in Jian Desktop.');
      const callback = await bridge.prepare();
      const cancel = () => void bridge.cancel(callback.id).catch(() => {});
      signal.addEventListener('abort', cancel, { once: true });
      try {
        signal.throwIfAborted();
        const { id, authorizationUrl } = await mcpApi.startOAuth(
          gatewayId,
          { name, url, redirectUri: callback.redirectUri },
          signal,
        );
        setAuthorizing(true);
        const result = await bridge.authorize(callback.id, authorizationUrl);
        await mcpApi.completeOAuth(gatewayId, id, result, signal);
      } finally {
        signal.removeEventListener('abort', cancel);
        setAuthorizing(false);
        await bridge.cancel(callback.id).catch(() => {});
      }
    },
    onSuccess: async (_, { signal }) => {
      if (!signal.aborted) await onConnected();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (connect.isPending) return;

    work.current?.abort();
    const controller = new AbortController();
    work.current = controller;
    connect.mutate({ form: new FormData(event.currentTarget), signal: controller.signal });
  }

  return (
    <Overlay
      size="form"
      title="Connect an MCP server"
      open={open}
      onOpenChange={(next) => !next && onClose()}
      onExitComplete={onExitComplete}
    >
      <form id={formId} className="grid gap-4 p-7" onSubmit={submit}>
        <h2 className="pr-8 text-lg font-semibold">Connect an MCP server</h2>
        <fieldset disabled={connect.isPending} className="grid gap-3">
          <InputField
            label="Name"
            name="name"
            required
            maxLength={32}
            pattern="[a-z][a-z0-9_\\-]{0,31}"
            placeholder="my-tools"
          />
          {capabilities.stdio && (
            <Select
              label="Transport"
              look="field"
              value={transport}
              options={[
                { value: 'http', label: 'Streamable HTTP' },
                { value: 'stdio', label: 'STDIO' },
              ]}
              onChange={(next) => setTransport(next === 'stdio' ? 'stdio' : 'http')}
              disabled={connect.isPending}
            />
          )}
          {transport === 'http' ? (
            <>
              <InputField
                label="Streamable HTTP URL"
                name="url"
                type="url"
                required
                maxLength={2048}
                placeholder="https://tools.example.com/mcp"
              />
              <Select
                label="Authentication"
                look="field"
                value={auth}
                options={[
                  ...(!capabilities.httpAuthenticationRequired
                    ? [{ value: 'none', label: 'None' }]
                    : []),
                  { value: 'headers', label: 'HTTP headers' },
                  { value: 'oauth', label: 'OAuth' },
                ]}
                onChange={(next) => setAuth(next === 'oauth' || next === 'headers' ? next : 'none')}
                disabled={connect.isPending}
              />
              {auth === 'headers' && (
                <JsonField
                  label="HTTP headers"
                  name="headers"
                  placeholder='{"Authorization": "Bearer …"}'
                  required
                />
              )}
            </>
          ) : (
            <>
              <InputField
                label="Command"
                name="command"
                required
                maxLength={8192}
                placeholder="node"
              />
              <JsonField label="Arguments (optional)" name="args" placeholder='["server.mjs"]' />
              <InputField label="Working directory (optional)" name="cwd" maxLength={8192} />
              <JsonField
                label="Environment variables (optional)"
                name="env"
                placeholder='{"LOG_LEVEL": "info"}'
              />
            </>
          )}
        </fieldset>
        {authorizing && (
          <p role="status" className="text-sm text-muted">
            Finish authorization in your browser.
          </p>
        )}
        {connect.error && (
          <p role="alert" className="text-sm text-bad-ink">
            {connect.error.message}
          </p>
        )}
      </form>
      <OverlayActions>
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" form={formId} variant="primary" disabled={connect.isPending}>
          {transport === 'http' && auth === 'oauth' ? 'Continue with OAuth' : 'Connect'}
        </Button>
      </OverlayActions>
    </Overlay>
  );
}
