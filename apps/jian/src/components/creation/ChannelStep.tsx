import type {
  ChannelAccountView,
  ChannelConnection,
  ChannelOwnerCodeView,
  ChannelStateView,
  CreateChannelAccountRequest,
  PairChannelRequest,
} from '@jian/protocol';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { type SubmitEvent, useEffect, useState } from 'react';
import { gatewayQueryKeys } from '../../hooks/useGatewayApi';
import { createChannelOwnerCode } from '../../platform/gatewayApi';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import { Button } from '../Button';
import { InputField } from '../InputField';
import { SelectField } from '../SelectField';

const connectionLabels: Record<ChannelConnection, string> = {
  disconnected: 'Not connected',
  connecting: 'Connecting',
  pairing: 'Waiting for you to pair',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  logged_out: 'Signed out — connect again',
};

interface ChannelStepProps {
  gatewayUrl: string;
  agentId: string;
  listChannels: (signal: AbortSignal) => Promise<ChannelAccountView[]>;
  createChannel: (request: CreateChannelAccountRequest) => Promise<ChannelAccountView>;
  pairChannel: (id: string, request: PairChannelRequest) => Promise<ChannelStateView>;
  readChannel: (id: string, signal: AbortSignal) => Promise<ChannelStateView>;
  /** Asks the gateway for the code that tells the agent which account on the channel is yours. */
  makeOwnerCode?: (id: string) => Promise<ChannelOwnerCodeView>;
  onBusyChange?: (busy: boolean) => void;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : 'The channel could not be connected.';
}

export function ChannelStep({
  gatewayUrl,
  agentId,
  listChannels,
  createChannel,
  pairChannel,
  readChannel,
  makeOwnerCode = (id) => createChannelOwnerCode(gatewayUrl, id),
  onBusyChange,
}: ChannelStepProps) {
  const queryClient = useQueryClient();
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [telegramToken, setTelegramToken] = useState('');
  const [pairingMethod, setPairingMethod] = useState<'qr' | 'code'>('qr');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ownerCode, setOwnerCode] = useState<ChannelOwnerCodeView | null>(null);
  const accountsQuery = useQuery({
    queryKey: gatewayQueryKeys.channels(gatewayUrl, agentId),
    queryFn: ({ signal }) => listChannels(signal),
  });
  const channelStateQuery = useQuery({
    queryKey: gatewayQueryKeys.channelState(gatewayUrl, selectedChannelId ?? ''),
    queryFn: ({ signal }) => readChannel(selectedChannelId as string, signal),
    enabled: selectedChannelId !== null,
    refetchInterval: (query) => {
      const state = query.state.data;
      if (state?.connection === 'logged_out') return false;
      // Once connected, it only waits for the owner code to come back from the chat.
      if (state?.connection === 'connected' && (state.account.ownerAddress || !ownerCode)) {
        return false;
      }
      return query.state.error ? 3_000 : 2_000;
    },
  });
  const accounts = accountsQuery.data ?? [];
  const channelState = channelStateQuery.data ?? null;
  const visibleError =
    error ||
    (accountsQuery.error ? messageOf(accountsQuery.error) : '') ||
    (channelStateQuery.error ? messageOf(channelStateQuery.error) : '');

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const selectChannel = (id: string) => {
    setOwnerCode(null);
    setSelectedChannelId(id);
  };

  const showChannelState = (state: ChannelStateView) => {
    selectChannel(state.account.id);
    queryClient.setQueryData(gatewayQueryKeys.channelState(gatewayUrl, state.account.id), state);
  };

  const connectWhatsApp = async () => {
    setBusy(true);
    setError('');
    try {
      let account = accounts.find((item) => item.provider === 'whatsapp');
      if (!account) {
        account = await createChannel({
          provider: 'whatsapp',
          ownerAddress: null,
          token: null,
        });
      }
      const state =
        account.status === 'connected'
          ? null
          : await pairChannel(account.id, {
              method: pairingMethod,
              phone: pairingMethod === 'code' ? phone : null,
            });
      if (state) showChannelState(state);
      else selectChannel(account.id);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const connectTelegram = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const account = await createChannel({
        provider: 'telegram',
        ownerAddress: null,
        token: telegramToken.trim(),
      });
      setTelegramToken('');
      selectChannel(account.id);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const inspectChannel = (id: string) => {
    setError('');
    selectChannel(id);
  };

  const linkOwner = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      setOwnerCode(await makeOwnerCode(id));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const ownerLink = ownerCode?.link ? webAddress(ownerCode.link) : null;
  const openOwnerLink = (link: string) => {
    openLink(link).catch((failure: unknown) => setError(messageOf(failure)));
  };

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-7">
      <header className="grid gap-2">
        <h2 className="text-lg font-medium tracking-tight">Reach your agent elsewhere.</h2>
        <p className="text-sm leading-relaxed text-muted">
          Connect WhatsApp or Telegram if you like. You can set up channels later, too.
        </p>
      </header>

      {accountsQuery.isPending ? (
        <p className="text-center text-sm text-muted" role="status">
          Checking existing channels…
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <section className="grid content-start gap-4 rounded-2xl border border-glass-edge bg-glass-hover p-4 sm:p-5">
            <div className="grid gap-1">
              <h2 className="font-medium">WhatsApp</h2>
              <p className="text-sm leading-relaxed text-muted">
                Pair a phone by scanning a private QR code.
              </p>
            </div>
            <SelectField
              label="Pairing method"
              value={pairingMethod}
              options={[
                { value: 'qr', label: 'Scan a QR code' },
                { value: 'code', label: 'Use a phone number' },
              ]}
              onChange={(method) => setPairingMethod(method as 'qr' | 'code')}
              disabled={busy}
            />
            {pairingMethod === 'code' ? (
              <InputField
                label="Phone number with country code"
                type="tel"
                autoComplete="tel"
                maxLength={24}
                placeholder="+1 555 0100"
                required
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                disabled={busy}
              />
            ) : null}
            <Button
              type="button"
              variant="primary"
              disabled={busy || (pairingMethod === 'code' && !phone.trim())}
              onClick={() => void connectWhatsApp()}
            >
              {accounts.some((item) => item.provider === 'whatsapp')
                ? 'Pair WhatsApp'
                : 'Connect WhatsApp'}
            </Button>
          </section>

          <form
            className="grid content-start gap-4 rounded-2xl border border-glass-edge bg-glass-hover p-4 sm:p-5"
            onSubmit={(event) => void connectTelegram(event)}
          >
            <div className="grid gap-1">
              <h2 className="font-medium">Telegram</h2>
              <p className="text-sm leading-relaxed text-muted">
                Connect a bot token from BotFather.
              </p>
            </div>
            {accounts.some((item) => item.provider === 'telegram') ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  const account = accounts.find((item) => item.provider === 'telegram');
                  if (account) inspectChannel(account.id);
                }}
              >
                View Telegram status
              </Button>
            ) : (
              <>
                <InputField
                  label="Bot token"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  required
                  value={telegramToken}
                  onChange={(event) => setTelegramToken(event.target.value)}
                  disabled={busy}
                />
                <Button type="submit" variant="primary" disabled={busy || !telegramToken.trim()}>
                  Connect Telegram
                </Button>
              </>
            )}
          </form>
        </div>
      )}

      {accounts.length > 0 ? (
        <section className="grid gap-3" aria-label="Existing channel accounts">
          {accounts.map((account) => (
            <button
              key={account.id}
              type="button"
              className="flex items-center justify-between gap-4 rounded-2xl border border-glass-edge bg-glass-hover px-4 py-3 text-left transition hover:bg-glass-press"
              onClick={() => inspectChannel(account.id)}
            >
              <span className="font-medium capitalize">{account.provider}</span>
              <span className="text-xs text-muted">{account.status.replaceAll('_', ' ')}</span>
            </button>
          ))}
        </section>
      ) : null}

      <p className="text-center text-sm text-muted">
        New contacts need your approval before your agent replies.
      </p>

      {channelState ? (
        <section className="grid justify-items-center gap-4 rounded-2xl border border-glass-edge bg-glass-hover p-5 text-center">
          <h2 className="font-medium capitalize">{channelState.account.provider}</h2>
          {channelState.pairing?.type === 'qr' ? (
            <div className="rounded-2xl bg-white p-3">
              <QRCodeSVG
                value={channelState.pairing.payload}
                size={208}
                level="M"
                title="QR code to pair WhatsApp"
              />
            </div>
          ) : channelState.pairing?.type === 'code' ? (
            <p className="rounded-xl bg-glass-press px-5 py-3 font-mono text-lg tracking-[0.2em]">
              {channelState.pairing.code}
            </p>
          ) : null}
          <p role="status" aria-live="polite" className="text-sm text-muted">
            {connectionLabels[channelState.connection]}
          </p>
          {channelState.pairing?.type === 'qr' ? (
            <p className="max-w-sm text-xs leading-relaxed text-muted">
              Keep this QR code private. Scan it from WhatsApp’s Linked devices screen.
            </p>
          ) : null}
          {channelState.connection === 'connected' ? (
            channelState.account.ownerAddress ? (
              <p className="text-sm text-muted">Linked to you: your messages here are yours.</p>
            ) : (
              <div className="grid max-w-sm justify-items-center gap-3">
                <p className="text-xs leading-relaxed text-muted">
                  Your agent does not know you here yet. Send it a one-time code from your own
                  account, or your messages are treated as a stranger’s.
                </p>
                {ownerCode ? (
                  <>
                    {ownerLink ? (
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => openOwnerLink(ownerLink)}
                      >
                        Open in Telegram
                      </Button>
                    ) : null}
                    <p className="text-xs leading-relaxed text-muted">
                      {ownerLink ? 'Then press Start, or send ' : 'Send '}
                      <code className="font-mono text-ink">/start {ownerCode.code}</code> from your
                      account. It works once, until{' '}
                      {new Date(ownerCode.expiresAtMs).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      .
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => void linkOwner(channelState.account.id)}
                    >
                      New code
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busy}
                    onClick={() => void linkOwner(channelState.account.id)}
                  >
                    Link your account
                  </Button>
                )}
              </div>
            )
          ) : null}
        </section>
      ) : null}

      {visibleError ? (
        <p role="alert" className="text-sm text-bad">
          {visibleError}
        </p>
      ) : null}
    </div>
  );
}
