import { useId } from 'react';
import { useProviderConnection } from '../../hooks/providers/useProviderConnection';
import type { ProviderAccount, ProviderChoice } from '../../lib/providers/catalog';
import { connectionHint, connectionModes, credentialLabel } from '../../lib/providers/connection';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { OverlayActions } from '../ui/Overlay';
import { Segmented } from '../ui/Segmented';
import { CodexVerification } from './CodexVerification';
import { ProviderMark } from './ProviderMark';

export function ProviderConnectForm({
  provider,
  account,
  anotherAccount,
  gatewayId,
  busy,
  setBusy,
  onOpenChange,
}: {
  provider: ProviderChoice;
  account?: ProviderAccount;
  anotherAccount: boolean;
  gatewayId: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const formId = useId();
  const connection = useProviderConnection({
    provider,
    account,
    gatewayId,
    busy,
    setBusy,
    onOpenChange,
  });
  const { mode, error, verification, canConnect, isChatGpt, needsAddress, close } = connection;
  const modes = account ? null : connectionModes(provider);

  return (
    <form
      id={formId}
      className="grid gap-5 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        void connection.submit(event.currentTarget);
      }}
    >
      <header className="grid gap-1.5 pr-10">
        <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
          <ProviderMark kind={provider.id} />
          <span>{account ? `Reconnect ${account.label}` : `Connect ${provider.name}`}</span>
        </h2>
        <p className="text-sm leading-relaxed text-muted">
          {account
            ? isChatGpt
              ? 'Sign in again to refresh this ChatGPT connection.'
              : 'Enter a new credential for this account.'
            : needsAddress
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
              onChange={connection.changeMode}
            />
            <small className="text-xs leading-snug text-muted">
              {connectionHint(provider.id === 'openai', mode)}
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
                onChange={(event) =>
                  connection.setHasAddress(Boolean(event.currentTarget.value.trim()))
                }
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
              onChange={(event) =>
                connection.setHasCredential(event.currentTarget.value.trim().length >= 8)
              }
            />
            {!account ? (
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
            ) : null}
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
              : account
                ? 'Reconnect'
                : 'Connect'}
        </Button>
      </OverlayActions>
    </form>
  );
}
