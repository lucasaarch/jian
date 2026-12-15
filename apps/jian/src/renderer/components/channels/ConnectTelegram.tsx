import { useId, useState } from 'react';
import { type Channel, channelsApi } from '../../api/channels';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';

export function ConnectTelegram({
  gatewayId,
  agentId,
  onConnected,
  onClose,
}: {
  gatewayId: string;
  agentId: string;
  onConnected: (channel: Channel) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function connect() {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const { channel } = await channelsApi.connect(gatewayId, agentId, {
        type: 'telegram',
        botToken: key.trim(),
        webhookBaseUrl: endpoint.trim(),
      });
      onConnected(channel);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not connect the channel.');
    } finally {
      setPending(false);
    }
  }

  const close = () => {
    if (!pending) setOpen(false);
  };

  return (
    <Overlay
      title="Connect Telegram"
      open={open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onExitComplete={onClose}
      size="form"
    >
      <form
        id={formId}
        className="grid gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <h2 className="pr-10 text-base font-semibold">Connect Telegram</h2>
        <InputField
          label="Bot token"
          type="password"
          required
          value={key}
          disabled={pending}
          onChange={(event) => setKey(event.target.value)}
        />
        <InputField
          label="Public webhook URL"
          type="url"
          required
          value={endpoint}
          disabled={pending}
          onChange={(event) => setEndpoint(event.target.value)}
        />
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
        <OverlayActions>
          <Button type="button" variant="ghost" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" form={formId} disabled={pending}>
            Connect
          </Button>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
