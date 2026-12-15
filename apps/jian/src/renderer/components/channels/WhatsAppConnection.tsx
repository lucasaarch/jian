import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { type Channel, channelsApi } from '../../api/channels';
import { channelConnectionQuery } from '../../queries/channels';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { StatusMark } from '../ui/StatusMark';

export function useWhatsAppConnection(gatewayId: string, agentId: string, channel: Channel) {
  const client = useQueryClient();
  const options = channelConnectionQuery(gatewayId, agentId, channel.id);
  const enabled = channel.type === 'whatsapp' && channel.enabled;
  const connection = useQuery({ ...options, enabled });
  const change = useMutation({
    mutationFn: (action: 'restart' | 'stop') => channelsApi[action](gatewayId, agentId, channel.id),
    onSuccess: async (snapshot) => {
      await client.cancelQueries({ queryKey: options.queryKey });
      client.setQueryData(options.queryKey, snapshot);
      void client.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  const state = connection.data;
  return {
    enabled,
    status: state?.status,
    qr:
      state?.status === 'qr' &&
      state.qr &&
      /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(state.qr)
        ? state.qr
        : null,
    accountId: state?.accountId,
    message: change.error?.message ?? connection.error?.message ?? state?.error,
    pending: change.isPending,
    restart: () => change.mutate('restart'),
    stop: () => change.mutate('stop'),
  };
}

const instructions = [
  [1, 'Open WhatsApp on your phone.'],
  [
    2,
    <>
      Tap <strong className="font-medium text-ink">Linked devices</strong>, then{' '}
      <strong className="font-medium text-ink">Link a device</strong>.
    </>,
  ],
  [3, 'Scan this QR code.'],
] as const;

export function WhatsAppConnection({
  connection,
}: {
  connection: ReturnType<typeof useWhatsAppConnection>;
}) {
  const { status, qr, accountId, pending, message, restart } = connection;
  const linking = Boolean(qr) || (!message && (!status || status === 'connecting'));
  return (
    <Card as="section" aria-label="WhatsApp pairing" padding="none" className="@container">
      {linking ? (
        <div className="flex flex-col-reverse items-center justify-between gap-6 p-5 @min-[30rem]:flex-row @min-[30rem]:p-6">
          <div className="grid min-w-0 gap-4">
            <h2 className="text-base font-semibold tracking-tight">Link your phone</h2>
            <ol className="grid gap-3 text-sm text-muted">
              {instructions.map(([step, instruction]) => (
                <li key={step} className="flex items-baseline gap-2.5">
                  <span
                    aria-hidden="true"
                    className="grid size-5 shrink-0 place-items-center rounded-full bg-glass-hover text-[11px] font-medium text-ink"
                  >
                    {step}
                  </span>
                  <span>{instruction}</span>
                </li>
              ))}
            </ol>
            {qr ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="-ml-2.5 w-fit"
                disabled={pending}
                onClick={restart}
              >
                <RefreshCw size={13} aria-hidden="true" />
                Refresh code
              </Button>
            ) : (
              <p role="status" className="flex h-7 items-center gap-2 text-muted">
                <StatusMark status="running" size={16} />
                Getting QR code…
              </p>
            )}
          </div>
          {qr ? (
            <img
              src={qr}
              alt="WhatsApp pairing QR code"
              width={216}
              height={216}
              className="aspect-square w-54 max-w-full shrink-0 rounded-panel bg-white p-2"
            />
          ) : (
            <div
              aria-hidden="true"
              className="aspect-square w-54 max-w-full shrink-0 rounded-panel bg-glass-hover motion-safe:animate-pulse"
            />
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p role="status" className="flex min-w-0 items-center gap-2 font-medium">
            <span
              className={`size-2 shrink-0 rounded-full ${status === 'connected' ? 'bg-good' : status === 'disconnected' ? 'bg-muted' : 'bg-bad'}`}
            />
            {status === 'connected'
              ? 'Connected'
              : status === 'disconnected'
                ? 'Disconnected'
                : 'Connection failed'}
          </p>
          {status === 'connected' ? (
            <span className="wrap-anywhere text-muted">
              {accountId?.replace(/^(\d+)@s\.whatsapp\.net$/, '+$1')}
            </span>
          ) : (
            <Button type="button" size="field" disabled={pending} onClick={restart}>
              {status === 'disconnected' ? 'Connect' : 'Reconnect'}
            </Button>
          )}
        </div>
      )}
      {message ? (
        <p role="alert" className="px-4 pb-4 text-sm text-bad">
          {message}
        </p>
      ) : null}
    </Card>
  );
}
