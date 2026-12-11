import type { GetWebSearchResponse } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug, Unplug } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { type WebSearchProvider, webSearchApi } from '../../api/web-search';
import braveLogo from '../../assets/provider-logos/brave-search.svg?no-inline';
import tavilyDarkLogo from '../../assets/provider-logos/tavily-dark.svg?no-inline';
import tavilyLightLogo from '../../assets/provider-logos/tavily-light.svg?no-inline';
import { useOverlaySelection } from '../../hooks/useOverlaySelection';
import { webSearchProviderChoices } from '../../lib/providers/catalog';
import { webSearchStatusQuery } from '../../queries/web-search';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { DisconnectProviderDialog } from './DisconnectProviderDialog';
import { ProviderAccountRow, ProviderSettingsCard } from './ProviderSettingsCard';

type SearchProvider = (typeof webSearchProviderChoices)[number];

function SearchProviderMark({ provider }: { provider: WebSearchProvider }) {
  if (provider === 'brave') {
    return <img src={braveLogo} alt="" className="size-6 object-contain" />;
  }
  // Tavily provides separate marks to keep its approved colours on both surfaces.
  return (
    <>
      <img src={tavilyLightLogo} alt="" className="size-6 object-contain dark:hidden" />
      <img src={tavilyDarkLogo} alt="" className="hidden size-6 object-contain dark:block" />
    </>
  );
}

export function WebSearchSettings({ gatewayId }: { gatewayId: string }) {
  const client = useQueryClient();
  const query = webSearchStatusQuery(gatewayId);
  const status = useQuery(query);
  const {
    selection: dialog,
    open,
    show,
    close,
    onExitComplete,
  } = useOverlaySelection<
    | { provider: SearchProvider; kind: 'edit'; reconnecting: boolean }
    | { provider: SearchProvider; kind: 'disconnect' }
  >();
  const updated = (next: GetWebSearchResponse) => {
    client.setQueryData(query.queryKey, next);
    close();
  };
  const disconnect = useMutation({
    mutationFn: (provider: WebSearchProvider) => webSearchApi.disconnect(gatewayId, provider),
    onSuccess: updated,
  });
  const configured = status.data?.providers ?? [];

  return (
    <div className="grid gap-2.5" aria-busy={status.isPending}>
      {status.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
          <p>{status.error.message}</p>
          <Button type="button" size="field" variant="ghost" onClick={() => void status.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {webSearchProviderChoices.map((provider) => {
        const { value, label } = provider;
        const connected = configured.includes(value);
        return (
          <ProviderSettingsCard
            key={value}
            name={label}
            icon={<SearchProviderMark provider={value} />}
            action={
              connected ? undefined : (
                <Button
                  type="button"
                  size="field"
                  aria-label={`Connect ${label}`}
                  disabled={status.isPending}
                  onClick={() => show({ provider, kind: 'edit', reconnecting: false })}
                >
                  Connect
                </Button>
              )
            }
          >
            {connected ? (
              <ProviderAccountRow
                name="API key"
                detail="Configured"
                actionsFor={label}
                actions={[
                  {
                    label: 'Reconnect…',
                    icon: Plug,
                    run: () => show({ provider, kind: 'edit', reconnecting: true }),
                  },
                  {
                    label: 'Disconnect…',
                    icon: Unplug,
                    danger: true,
                    run: () => {
                      disconnect.reset();
                      show({ provider, kind: 'disconnect' });
                    },
                  },
                ]}
              />
            ) : null}
          </ProviderSettingsCard>
        );
      })}
      {dialog?.kind === 'edit' ? (
        <SearchKeyDialog
          gatewayId={gatewayId}
          provider={dialog.provider}
          reconnecting={dialog.reconnecting}
          open={open}
          onExitComplete={onExitComplete}
          close={close}
          onSave={updated}
        />
      ) : null}
      {dialog?.kind === 'disconnect' ? (
        <DisconnectProviderDialog
          name={dialog.provider.label}
          open={open}
          onExitComplete={onExitComplete}
          busy={disconnect.isPending}
          error={disconnect.error?.message}
          close={close}
          confirm={() => disconnect.mutate(dialog.provider.value)}
        />
      ) : null}
    </div>
  );
}

function SearchKeyDialog({
  gatewayId,
  provider,
  reconnecting,
  open,
  onExitComplete,
  close,
  onSave,
}: {
  gatewayId: string;
  provider: SearchProvider;
  reconnecting: boolean;
  open: boolean;
  onExitComplete: () => void;
  close: () => void;
  onSave: (result: GetWebSearchResponse) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const verb = reconnecting ? 'Reconnect' : 'Connect';
  const title = `${verb} ${provider.label}`;

  async function save() {
    const key = apiKey.trim();
    if (!key || busy) return;
    setBusy(true);
    setError('');
    try {
      onSave(await webSearchApi.connect(gatewayId, { provider: provider.value, apiKey: key }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the API key.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Overlay
      open={open}
      onExitComplete={onExitComplete}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      initialFocus={field}
      size="form"
      title={title}
      closeButton={false}
    >
      <form
        id={id}
        className="grid gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 className="text-lg font-semibold">{title}</h2>
        <InputField
          ref={field}
          label="API key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          value={apiKey}
          disabled={busy}
          onChange={(event) => setApiKey(event.target.value)}
        />
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
      </form>
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" form={id} variant="primary" disabled={busy || !apiKey.trim()}>
          {verb}
        </Button>
      </OverlayActions>
    </Overlay>
  );
}
