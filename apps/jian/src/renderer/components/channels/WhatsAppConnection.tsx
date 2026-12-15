import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { channelsApi } from '../../api/channels';
import { channelConnectionQuery } from '../../queries/channels';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';

const labels = {
  disconnected: 'Disconnected',
  connecting: 'Connecting',
  qr: 'Waiting for pairing',
  connected: 'Connected',
  error: 'Connection failed',
};

export function WhatsAppConnection({
  gatewayId,
  agentId,
  channelId,
}: {
  gatewayId: string;
  agentId: string;
  channelId: string;
}) {
  const client = useQueryClient();
  const options = channelConnectionQuery(gatewayId, agentId, channelId);
  const connection = useQuery(options);
  const change = useMutation({
    mutationFn: (action: 'restart' | 'stop') => channelsApi[action](gatewayId, agentId, channelId),
    onSuccess: async (snapshot) => {
      await client.cancelQueries({ queryKey: options.queryKey });
      client.setQueryData(options.queryKey, snapshot);
      void client.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  const status = connection.data?.status;
  const qr = connection.data?.qr;
  const message = change.error?.message ?? connection.error?.message ?? connection.data?.error;
  return (
    <Card as="section" aria-label="WhatsApp pairing" padding="sm" className="grid gap-3">
      <p role="status" className="font-medium">
        {status ? labels[status] : 'Loading connection…'}
      </p>
      {connection.data?.accountId ? <p>{connection.data.accountId}</p> : null}
      {qr && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qr) ? (
        <>
          <img
            src={qr}
            alt="WhatsApp pairing QR code"
            width={200}
            height={200}
            className="rounded-control bg-white"
          />
          <p className="text-sm text-muted">Scan the QR code from Linked Devices in WhatsApp.</p>
        </>
      ) : null}
      {message ? (
        <p role="alert" className="text-sm text-bad">
          {message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="field"
          disabled={change.isPending}
          onClick={() => change.mutate('restart')}
        >
          {status === 'disconnected' ? 'Connect' : 'Reconnect'}
        </Button>
        {status && status !== 'disconnected' ? (
          <Button
            type="button"
            size="field"
            disabled={change.isPending}
            onClick={() => change.mutate('stop')}
          >
            Stop connection
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
