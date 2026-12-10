import { useQueryClient } from '@tanstack/react-query';
import { type SubmitEvent, useCallback, useId, useState } from 'react';
import { connectProvider } from '../../queries/providers';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { Segmented } from '../Segmented';
import { CodexVerification } from './CodexVerification';
import { type ProviderChoice, ProviderMark } from './providerCatalog';
import { useDeviceVerification } from './useDeviceVerification';

type ConnectionMode = 'api' | 'subscription' | 'chatgpt';
const api = { value: 'api', label: 'API key' } as const;
const anthropicModes: { value: ConnectionMode; label: string }[] = [
  api,
  { value: 'subscription', label: 'Claude plan' },
];
const codexModes: { value: ConnectionMode; label: string }[] = [
  api,
  { value: 'chatgpt', label: 'ChatGPT account' },
];

function connectionHint(openai: boolean, mode: ConnectionMode) {
  if (openai) {
    return mode === 'chatgpt'
      ? 'Sign in with ChatGPT to use Codex. No API key is needed.'
      : 'Use an OpenAI API key. OpenAI bills API usage separately from a ChatGPT plan.';
  }
  return mode === 'subscription'
    ? 'Use your Claude plan with a setup token from Claude Code.'
    : 'Use an Anthropic API key. Anthropic bills API usage separately from a Claude plan.';
}

function credentialLabel(provider: ProviderChoice, mode: ConnectionMode) {
  if (provider.id === 'anthropic') {
    return mode === 'subscription' ? 'Claude setup token' : 'Anthropic API key';
  }
  if (provider.id === 'openai') return 'OpenAI API key';
  if (provider.id === 'openai-compatible' || provider.id === 'groq') return 'API key';
  return `${provider.name} API key`;
}

export function ProviderConnectDialog({
  open,
  provider,
  anotherAccount,
  gatewayId,
  onOpenChange,
}: {
  open: boolean;
  provider: ProviderChoice;
  anotherAccount: boolean;
  gatewayId: string;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen || !busy) onOpenChange(nextOpen);
      }}
      title={`Connect ${provider.name}`}
      size="form"
      animation="stepper"
      closeButton={!busy}
    >
      {open ? (
        <ConnectForm
          provider={provider}
          anotherAccount={anotherAccount}
          gatewayId={gatewayId}
          busy={busy}
          setBusy={setBusy}
          onOpenChange={onOpenChange}
        />
      ) : null}
    </Dialog>
  );
}

function ConnectForm({
  provider,
  anotherAccount,
  gatewayId,
  busy,
  setBusy,
  onOpenChange,
}: {
  provider: ProviderChoice;
  anotherAccount: boolean;
  gatewayId: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const formId = useId();
  const [mode, setMode] = useState<ConnectionMode>('api');
  const [error, setError] = useState('');
  const [hasCredential, setHasCredential] = useState(false);
  const [hasAddress, setHasAddress] = useState(false);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const verification = useDeviceVerification(gatewayId, close);
  const openai = provider.id === 'openai';
  const modes = openai ? codexModes : provider.id === 'anthropic' ? anthropicModes : null;
  const isChatGpt = mode === 'chatgpt';
  const needsAddress = provider.id === 'openai-compatible';
  const canConnect = isChatGpt
    ? !verification.login || verification.canRestart
    : hasCredential && (!needsAddress || hasAddress);

  function changeMode(next: ConnectionMode) {
    if (busy || next === mode) return;
    setMode(next);
    setHasCredential(false);
    setError('');
    verification.clear();
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canConnect || busy) return;
    const form = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      if (mode === 'chatgpt') {
        await verification.start();
        return;
      }
      await connectProvider(client, gatewayId, {
        provider: provider.id,
        mode,
        credential: String(form.get('credential') ?? '').trim(),
        label: String(form.get('label') ?? '').trim() || undefined,
        baseUrl: needsAddress ? String(form.get('baseUrl') ?? '').trim() : undefined,
      });
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The provider could not be connected.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form id={formId} className="grid gap-5 p-7" onSubmit={(event) => void submit(event)}>
      <header className="grid gap-1.5 pr-10">
        <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
          <ProviderMark kind={provider.id} />
          <span>Connect {provider.name}</span>
        </h2>
        <p className="text-sm leading-relaxed text-muted">
          {needsAddress
            ? 'Connect a server that speaks the OpenAI API. Your gateway stores credentials securely.'
            : 'Choose how to connect. Your gateway stores credentials securely.'}
        </p>
      </header>

      <fieldset disabled={busy} className="grid gap-4 border-0 p-0">
        {modes ? (
          <div className="grid gap-1.5">
            <span className="text-[13px] font-medium text-ink">How would you like to connect?</span>
            <Segmented
              label="How would you like to connect?"
              value={mode}
              options={modes}
              onChange={changeMode}
            />
            <small className="text-xs leading-snug text-muted">
              {connectionHint(openai, mode)}
            </small>
          </div>
        ) : null}
        {isChatGpt ? (
          <CodexVerification verification={verification} />
        ) : (
          <>
            {needsAddress ? (
              <InputField
                label="Address"
                name="baseUrl"
                hint="The server API root, through /v1. Private addresses must be allowed by the gateway."
                type="url"
                required
                maxLength={500}
                placeholder="https://server.example/v1"
                onChange={(event) => setHasAddress(Boolean(event.currentTarget.value.trim()))}
              />
            ) : null}
            <InputField
              key={mode}
              label={credentialLabel(provider, mode)}
              name="credential"
              hint={
                mode === 'subscription'
                  ? 'Create this token with claude setup-token. It uses your Claude plan.'
                  : 'What you save here is never shown again.'
              }
              type="password"
              autoComplete="off"
              spellCheck={false}
              minLength={8}
              maxLength={16_384}
              required
              onChange={(event) => setHasCredential(event.currentTarget.value.trim().length >= 8)}
            />
            <InputField
              label="Account name (optional)"
              name="label"
              hint={
                anotherAccount
                  ? 'Such as Work or Personal. This becomes the active account for this provider.'
                  : 'Such as Work or Personal. Left empty, it goes by how it signs in.'
              }
              maxLength={60}
              autoComplete="off"
            />
          </>
        )}
      </fieldset>

      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button form={formId} type="submit" variant="primary" disabled={busy || !canConnect}>
          {busy
            ? 'Connecting…'
            : isChatGpt
              ? verification.login
                ? 'Start over'
                : 'Continue with ChatGPT'
              : 'Connect'}
        </Button>
      </OverlayActions>
    </form>
  );
}
