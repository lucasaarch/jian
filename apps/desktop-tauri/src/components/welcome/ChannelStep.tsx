import type {
  ChannelAccountView,
  ChannelConnection,
  ChannelStateView,
  CreateChannelAccountRequest,
  PairChannelRequest,
} from '@jian/protocol';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { type SubmitEvent, useEffect, useState } from 'react';
import { gatewayQueryKeys } from '../../hooks/useGatewayApi';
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
  onBusyChange,
}: ChannelStepProps) {
  const queryClient = useQueryClient();
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [telegramToken, setTelegramToken] = useState('');
  const [pairingMethod, setPairingMethod] = useState<'qr' | 'code'>('qr');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const accountsQuery = useQuery({
    queryKey: gatewayQueryKeys.channels(gatewayUrl, agentId),
    queryFn: ({ signal }) => listChannels(signal),
  });
  const channelStateQuery = useQuery({
    queryKey: gatewayQueryKeys.channelState(gatewayUrl, selectedChannelId ?? ''),
    queryFn: ({ signal }) => readChannel(selectedChannelId as string, signal),
    enabled: selectedChannelId !== null,
    refetchInterval: (query) => {
      const connection = query.state.data?.connection;
      if (connection === 'connected' || connection === 'logged_out') return false;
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

  const showChannelState = (state: ChannelStateView) => {
    setSelectedChannelId(state.account.id);
    queryClient.setQueryData(gatewayQueryKeys.channelState(gatewayUrl, state.account.id), state);
  };

  const connectWhatsApp = async () => {
    setBusy(true);
    setError('');
    try {
      let account = accounts.find((item) => item.provider === 'whatsapp');
      if (!account) {
        const created = await createChannel({
          provider: 'whatsapp',
          ownerAddress: null,
          token: null,
        });
        account = created;
      }
      const state =
        account.status === 'connected'
          ? null
          : await pairChannel(account.id, {
              method: pairingMethod,
              phone: pairingMethod === 'code' ? phone : null,
            });
      if (state) showChannelState(state);
      else setSelectedChannelId(account.id);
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
      setSelectedChannelId(account.id);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const inspectChannel = (id: string) => {
    setError('');
    setSelectedChannelId(id);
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
              onChange={(event) => setPairingMethod(event.target.value as 'qr' | 'code')}
              disabled={busy}
            >
              <option value="qr">Scan a QR code</option>
              <option value="code">Use a phone number</option>
            </SelectField>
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
