import type { ConnectChannelData } from '@jian/protocol';
import { useId, useState } from 'react';
import type { Channel } from '../../api/channels';
import { channelsApi } from '../../api/channels';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { Select } from '../ui/Select';
import { channelTypeLabels } from './channelLabels';

type ChannelInput = ConnectChannelData['body'];
type InboundProvider = NonNullable<Extract<ChannelInput, { type: 'email' }>['inboundProvider']>;
const inboundProviders = [
  { value: 'resend', label: 'Resend' },
  { value: 'cloudflare', label: 'Cloudflare' },
] as const;

export function ConnectChannel({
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
  const [type, setType] = useState<ChannelInput['type']>('telegram');
  const [address, setAddress] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [provider, setProvider] = useState<InboundProvider>('resend');
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [token, setToken] = useState<string>();
  const [created, setCreated] = useState<Channel>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  async function connect() {
    if (pending) return;
    const body: ChannelInput =
      type === 'telegram'
        ? { type, botToken: key.trim(), webhookBaseUrl: endpoint.trim() }
        : type === 'email'
          ? {
              type,
              address: address.trim(),
              apiKey: key.trim(),
              webhookSecret: secret.trim(),
              inboundProvider: provider,
            }
          : { type };
    setPending(true);
    setError('');
    try {
      const result = await channelsApi.connect(gatewayId, agentId, body);
      setKey('');
      setSecret('');
      if (result.token) {
        setToken(result.token);
        setCreated(result.channel);
      } else {
        onConnected(result.channel);
      }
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
      title={token ? 'API token' : 'Connect channel'}
      open={open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onExitComplete={() => (created ? onConnected(created) : onClose())}
      size="form"
    >
      {token ? (
        <div className="grid gap-3 p-7">
          <h2 className="pr-10 text-base font-semibold">API token</h2>
          <p>
            Copy this token now. Jian shows it once. Use it as the bearer token for the
            OpenAI-compatible API at <code>/openai/v1</code>.
          </p>
          <InputField label="API token" value={token} readOnly />
          <Button
            type="button"
            size="field"
            className="w-fit"
            onClick={() => {
              void navigator.clipboard.writeText(token).then(
                () => setCopied(true),
                () => setError('Could not copy. Select the token and copy it manually.'),
              );
            }}
          >
            Copy token
          </Button>
          {copied ? <p role="status">Token copied.</p> : null}
          {error ? (
            <p role="alert" className="text-bad">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <form
          id={formId}
          className="grid gap-4 p-7"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <h2 className="pr-10 text-base font-semibold">Connect channel</h2>
          <Select
            label="Channel type"
            value={type}
            options={Object.entries(channelTypeLabels).map(([value, label]) => ({ value, label }))}
            look="field"
            disabled={pending}
            onChange={(value) => {
              const next = Object.keys(channelTypeLabels).find((kind) => kind === value);
              if (next && Object.hasOwn(channelTypeLabels, next)) {
                setType(next as ChannelInput['type']);
                setKey('');
                setSecret('');
                setError('');
              }
            }}
          />
          {type === 'telegram' ? (
            <>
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
            </>
          ) : null}
          {type === 'email' ? (
            <>
              <InputField
                label="Email address"
                type="email"
                required
                value={address}
                disabled={pending}
                onChange={(event) => setAddress(event.target.value)}
              />
              <Select
                label="Inbound provider"
                value={provider}
                options={inboundProviders}
                look="field"
                disabled={pending}
                onChange={(value) => {
                  const selected = inboundProviders.find((item) => item.value === value);
                  if (selected) setProvider(selected.value);
                }}
              />
              <InputField
                label="API key"
                type="password"
                required
                value={key}
                disabled={pending}
                onChange={(event) => setKey(event.target.value)}
              />
              <InputField
                label="Webhook secret"
                type="password"
                required
                value={secret}
                disabled={pending}
                onChange={(event) => setSecret(event.target.value)}
              />
            </>
          ) : null}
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
              Connect channel
            </Button>
          </OverlayActions>
        </form>
      )}
    </Overlay>
  );
}
