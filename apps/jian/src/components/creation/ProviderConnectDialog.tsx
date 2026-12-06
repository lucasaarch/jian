import type {
  CreateProviderRequest,
  DeviceSignInStarted,
  ProviderAccountSummary,
  StartDeviceSignIn,
} from '@jian/protocol';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { type SubmitEvent, useEffect, useId, useRef, useState } from 'react';
import { useCodexDeviceLoginStatus } from '../../hooks/useGatewayApi';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { Segmented } from '../Segmented';
import { type ProviderChoice, ProviderMark } from './providerCatalog';

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : fallback;
}

export interface ProviderConnectDialogProps {
  open: boolean;
  provider: ProviderChoice | null;
  anotherAccount: boolean;
  gatewayUrl: string;
  onOpenChange: (open: boolean) => void;
  onSaveProvider: (request: CreateProviderRequest) => Promise<ProviderAccountSummary>;
  onStartCodexDeviceLogin: (request: StartDeviceSignIn) => Promise<DeviceSignInStarted>;
  onOpenAuthorizationUrl: (url: string) => Promise<void>;
  onProviderActivated: (provider: ProviderAccountSummary) => void;
}

export function ProviderConnectDialog({
  open,
  provider,
  anotherAccount,
  gatewayUrl,
  onOpenChange,
  onSaveProvider,
  onStartCodexDeviceLogin,
  onOpenAuthorizationUrl,
  onProviderActivated,
}: ProviderConnectDialogProps) {
  const formId = useId();
  const [providerMode, setProviderMode] = useState<'api' | 'subscription' | 'chatgpt'>('api');
  const [providerLabel, setProviderLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [codexLogin, setCodexLogin] = useState<DeviceSignInStarted | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const completedLoginId = useRef<string | null>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const isChatGpt = provider?.id === 'openai' && providerMode === 'chatgpt';
  const codexLoginStatus = useCodexDeviceLoginStatus(
    gatewayUrl,
    codexLogin?.loginId ?? null,
    open && isChatGpt,
  );
  const needsBaseUrl = provider?.id === 'ollama' || provider?.id === 'openai-compatible';
  const needsApiKey =
    !isChatGpt && provider?.id !== 'openai-compatible' && provider?.id !== 'ollama';
  const apiKeyLabel =
    provider?.id === 'anthropic'
      ? providerMode === 'subscription'
        ? 'Claude setup token'
        : 'Anthropic API key'
      : provider?.id === 'openai-compatible'
        ? 'API key (optional)'
        : provider?.id === 'ollama'
          ? 'Ollama API key (optional)'
          : provider?.id === 'openai'
            ? 'OpenAI API key'
            : provider?.id === 'groq'
              ? 'API key'
              : `${provider?.name ?? 'Provider'} credential`;
  const apiKeyHint =
    provider?.id === 'anthropic' && providerMode === 'subscription'
      ? 'Create this token with claude setup-token. It uses your Claude plan.'
      : provider?.id === 'anthropic'
        ? 'Billed separately by Anthropic, not through your Claude plan.'
        : provider?.id === 'openai'
          ? 'Billed through the OpenAI API, separately from your ChatGPT plan.'
          : provider?.id === 'openai-compatible'
            ? 'Only if your server asks for one. It is never shown again.'
            : provider?.id === 'ollama'
              ? 'Optional for local Ollama. Used for Ollama Cloud authentication.'
              : 'What you save here is never shown again.';

  useEffect(() => {
    if (!open || !provider) return;
    setProviderMode('api');
    setProviderLabel('');
    setApiKey('');
    setBaseUrl(provider.id === 'ollama' ? 'http://localhost:11434' : '');
    setCodexLogin(null);
    completedLoginId.current = null;
    setError('');
  }, [open, provider]);

  const changeOpen = (nextOpen: boolean, afterSave = false) => {
    if (!nextOpen && busy && !afterSave) return;
    if (!nextOpen) {
      setProviderLabel('');
      setApiKey('');
      setBaseUrl('');
      setCodexLogin(null);
      setError('');
    }
    onOpenChange(nextOpen);
  };

  const addProvider = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!provider) return;
    setBusy(true);
    setError('');
    try {
      if (isChatGpt) {
        if (!codexLogin) {
          const login = await onStartCodexDeviceLogin({
            label: providerLabel.trim() || null,
          });
          setCodexLogin(login);
          // Silent on failure: the Copy code button stays available.
          setCopied(
            await navigator.clipboard.writeText(login.userCode).then(
              () => true,
              () => false,
            ),
          );
          try {
            await onOpenAuthorizationUrl(login.verificationUrl);
          } catch {
            setError('The sign-in is ready. Use the button below to open ChatGPT in your browser.');
          }
        } else {
          setCodexLogin(null);
        }
        return;
      }

      const request: CreateProviderRequest = {
        provider: provider.id,
        mode: providerMode === 'subscription' ? 'subscription' : 'api',
        label: providerLabel.trim() || null,
        baseUrl: needsBaseUrl ? baseUrl.trim() : null,
        apiKey: apiKey.trim() || null,
      };
      onProviderActivated(await onSaveProvider(request));
      changeOpen(false, true);
    } catch (failure) {
      setError(messageOf(failure, 'The provider could not be connected.'));
    } finally {
      setBusy(false);
    }
  };

  const openChatGptSignIn = async () => {
    if (!codexLogin) return;
    setError('');
    try {
      await onOpenAuthorizationUrl(codexLogin.verificationUrl);
    } catch (failure) {
      setError(messageOf(failure, 'ChatGPT sign-in could not be opened.'));
    }
  };

  const copyDeviceCode = async () => {
    if (!codexLogin) return;
    try {
      await navigator.clipboard.writeText(codexLogin.userCode);
      setError('');
      setCopied(true);
    } catch {
      setError('Could not copy the code. Select it and copy it manually.');
    }
  };

  useEffect(() => {
    const loginId = codexLogin?.loginId;
    const account = codexLoginStatus.data?.account;
    if (
      !loginId ||
      codexLoginStatus.data?.status !== 'connected' ||
      !account ||
      completedLoginId.current === loginId
    ) {
      return;
    }
    completedLoginId.current = loginId;
    onProviderActivated(account);
    setProviderLabel('');
    setCodexLogin(null);
    setError('');
    onOpenChange(false);
  }, [codexLogin?.loginId, codexLoginStatus.data, onOpenChange, onProviderActivated]);

  return (
    <Dialog
      open={open && provider !== null}
      onOpenChange={changeOpen}
      title={provider ? `Connect ${provider.name}` : 'Connect provider'}
      closeButton={!busy}
      size="form"
      animation="stepper"
    >
      {provider ? (
        <form id={formId} className="grid gap-5 p-7" onSubmit={(event) => void addProvider(event)}>
          <header className="grid gap-1.5 pr-10">
            <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
              <ProviderMark kind={provider.id} />
              <span>Connect {provider.name}</span>
            </h2>
            <p className="text-sm leading-relaxed text-muted">
              {provider.id === 'openai-compatible'
                ? 'Any server that speaks the OpenAI API. Your gateway stores credentials securely.'
                : 'Choose how to connect. Your gateway stores credentials securely.'}
            </p>
          </header>

          <fieldset disabled={busy} className="grid gap-4 border-0 p-0">
            {provider.id === 'anthropic' || provider.id === 'openai' ? (
              <div className="grid gap-1.5">
                <span className="text-[13px] font-medium text-ink">
                  How would you like to connect?
                </span>
                <Segmented
                  label="How would you like to connect?"
                  value={providerMode}
                  options={
                    provider.id === 'anthropic'
                      ? [
                          { value: 'api', label: 'API key' },
                          { value: 'subscription', label: 'Claude plan' },
                        ]
                      : [
                          { value: 'api', label: 'API key' },
                          { value: 'chatgpt', label: 'ChatGPT account' },
                        ]
                  }
                  onChange={(value) => {
                    setProviderMode(value);
                    setError('');
                  }}
                />
                <small className="text-xs leading-snug text-muted">
                  {provider.id === 'anthropic'
                    ? providerMode === 'subscription'
                      ? 'Use your Claude plan. Create a setup token in Claude Code; no API key is needed.'
                      : 'Use an Anthropic API key. This is billed separately from a Claude plan.'
                    : providerMode === 'chatgpt'
                      ? 'Sign in with ChatGPT to use Codex. No API key is needed.'
                      : 'Use an OpenAI API key. API usage is billed separately from a ChatGPT plan.'}
                </small>
              </div>
            ) : null}
            {isChatGpt ? (
              <div className="grid gap-4">
                {codexLogin ? (
                  <div className="grid gap-3 rounded-xl border border-glass-edge bg-glass-hover p-4">
                    <p className="text-sm leading-relaxed text-ink">
                      1. Open ChatGPT and sign in to your account.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void openChatGptSignIn()}
                    >
                      <ExternalLink size={15} aria-hidden="true" />
                      Open ChatGPT verification
                    </Button>
                    <InputField
                      label="Code to enter on ChatGPT"
                      hint="Paste this code on the page that opens, then approve Jian's access."
                      value={codexLogin.userCode}
                      readOnly
                      spellCheck={false}
                      className="font-mono text-base font-semibold tracking-widest"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      aria-live="polite"
                      onClick={() => void copyDeviceCode()}
                    >
                      {copied ? (
                        <Check size={15} aria-hidden="true" />
                      ) : (
                        <Copy size={15} aria-hidden="true" />
                      )}
                      {copied ? 'Copied' : 'Copy code'}
                    </Button>
                    <p className="text-xs leading-relaxed text-muted">
                      {codexLoginStatus.data?.status === 'failed'
                        ? (codexLoginStatus.data.error ?? 'ChatGPT sign-in was not completed.')
                        : '2. Paste the code in your browser and approve access. Jian will finish connecting automatically.'}
                    </p>
                    {codexLoginStatus.isError ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p role="alert" className="text-xs text-bad">
                          {messageOf(
                            codexLoginStatus.error,
                            'Could not check the ChatGPT sign-in status.',
                          )}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void codexLoginStatus.refetch()}
                        >
                          Check again
                        </Button>
                      </div>
                    ) : codexLoginStatus.data?.status === 'failed' ? null : (
                      <p role="status" className="text-xs text-muted">
                        {codexLoginStatus.data?.status === 'pending'
                          ? 'Waiting for ChatGPT authorization…'
                          : 'Checking for authorization…'}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="rounded-xl border border-glass-edge bg-glass-hover p-4 text-sm leading-relaxed text-muted">
                    Continue to sign in with your ChatGPT account. Jian will connect Codex without
                    asking you to create or paste an API key.
                  </p>
                )}
                <InputField
                  label="Account name (optional)"
                  hint="Such as Personal or Work."
                  maxLength={60}
                  autoComplete="off"
                  value={providerLabel}
                  onChange={(event) => setProviderLabel(event.target.value)}
                />
              </div>
            ) : (
              <>
                {needsBaseUrl ? (
                  <InputField
                    label="Address"
                    hint={
                      provider.id === 'ollama'
                        ? 'The Ollama server root, usually http://localhost:11434. Private addresses must be allowed by the gateway.'
                        : 'The server API root, through /v1. Private addresses must be allowed by the gateway.'
                    }
                    type="url"
                    required
                    placeholder={
                      provider.id === 'ollama'
                        ? 'http://localhost:11434'
                        : 'https://server.example/v1'
                    }
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                ) : null}
                <InputField
                  label={apiKeyLabel}
                  hint={apiKeyHint}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required={needsApiKey}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                />
                <InputField
                  label="Account name (optional)"
                  hint={
                    anotherAccount
                      ? 'Such as Work or Personal. Runs move to this account once it is added; switch back any time.'
                      : 'Such as Work or Personal. Left empty, it goes by how it signs in.'
                  }
                  maxLength={60}
                  autoComplete="off"
                  value={providerLabel}
                  onChange={(event) => setProviderLabel(event.target.value)}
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
            <Button type="button" variant="ghost" disabled={busy} onClick={() => changeOpen(false)}>
              Cancel
            </Button>
            <Button
              form={formId}
              type="submit"
              variant="primary"
              disabled={
                busy ||
                (isChatGpt && Boolean(codexLogin) && codexLoginStatus.data?.status !== 'failed') ||
                (!isChatGpt && needsApiKey && !apiKey.trim()) ||
                (!isChatGpt && needsBaseUrl && !baseUrl.trim())
              }
            >
              {busy
                ? isChatGpt && codexLogin
                  ? 'Connecting ChatGPT…'
                  : 'Connecting…'
                : isChatGpt
                  ? codexLogin
                    ? 'Start over'
                    : 'Continue with ChatGPT'
                  : 'Connect'}
            </Button>
          </OverlayActions>
        </form>
      ) : null}
    </Dialog>
  );
}
