'use client';

import { RefreshCw, Unplug } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { channelUrl } from '../../components/channels/connect';
import { usePairing } from '../../components/channels/use-pairing';
import { Action, PageBody, PageHeading, surfaceCard } from '../../kit';
import type { Channel } from '../../lib/api';
import { useGatewayMode } from '../../lib/gateway-mode';
import { useActions } from '../../lib/workspace';
import { CopyLine } from './channel-copy-line';
import { ChannelSwitches } from './channel-switches';
import { ChannelMark, channelLabel, useDevice } from './channel-title';

export function ChannelDetail({
  channel,
  disconnect,
}: {
  channel: Channel;
  disconnect: () => void;
}) {
  const actions = useActions();
  const { api, busy } = actions;
  const local = useGatewayMode() === 'local';
  const { data: device } = useDevice(api, channel);
  return (
    <PageBody labelledBy="channel-name">
      <PageHeading
        id="channel-name"
        title={
          <>
            <ChannelMark type={channel.type} />
            {channelLabel(channel.type)}
          </>
        }
        actions={
          device?.status !== 'disconnected' && (
            <Action tone="danger" size="field" disabled={busy} onClick={disconnect}>
              <Unplug size={15} /> Disconnect
            </Action>
          )
        }
      />
      {channel.type === 'whatsapp' && <WhatsAppConnection channel={channel} />}
      <section className="grid gap-3">
        <h2 className="text-sm font-semibold">Access</h2>
        <ChannelSwitches channel={channel} actions={actions} />
      </section>
      {channel.type !== 'whatsapp' && !(local && channel.type === 'telegram') && (
        <section className="grid min-w-0 gap-3">
          <h2 className="text-sm font-semibold">Webhook</h2>
          <div className={`${surfaceCard} divide-y divide-glass-edge`}>
            {channel.emailAddress && <CopyLine label="Address" value={channel.emailAddress} />}
            <CopyLine label="Webhook URL" value={channelUrl(channel)} />
          </div>
          {channel.type === 'api' && (
            <p className="text-xs text-muted">Send the token in X-Jian-Channel-Token.</p>
          )}
        </section>
      )}
    </PageBody>
  );
}

function WhatsAppConnection({ channel }: { channel: Channel }) {
  const { api, mutate, busy } = useActions();
  const { connection, qr, unreadable, start } = usePairing(channel.profileId, channel, api);
  const status = connection?.status;
  const restart = () => void mutate(start, 'Connection requested.');
  return (
    <section
      aria-label="WhatsApp connection"
      className={`${surfaceCard} @container grid gap-3 p-4 text-sm`}
    >
      {status === 'qr' || status === 'connecting' ? (
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="grid min-w-0 flex-[1_1_16rem] gap-3">
            <h2 className="font-semibold">Link a device</h2>
            <ol className="grid gap-3">
              {[
                'Open WhatsApp on your phone.',
                'Go to Settings or Menu → Linked devices.',
                'Tap Link a device and scan the QR code.',
              ].map((step, i) => (
                <li key={step} className="flex items-start gap-2">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-glass-press text-xs">
                    {i + 1}
                  </span>
                  {step}
                </li>
              ))}
            </ol>
            {qr ? (
              <Action tone="quiet" size="small" className="w-fit" disabled={busy} onClick={restart}>
                <RefreshCw size={13} />
                Refresh code
              </Action>
            ) : (
              <p role="status" className="text-muted">
                Getting QR code…
              </p>
            )}
          </div>
          {qr ? (
            <QRCodeSVG
              value={qr.qr}
              title="WhatsApp pairing QR code"
              size={216}
              marginSize={3}
              className="mx-auto h-auto max-w-full rounded-xl @min-[32rem]:mx-0"
            />
          ) : (
            <div className="aspect-square w-54 max-w-full rounded-xl bg-glass-hover motion-safe:animate-pulse" />
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="flex items-center gap-2 font-medium">
            <span
              className={`size-2 rounded-full ${status === 'connected' ? 'bg-good' : status === 'error' ? 'bg-bad' : 'bg-muted'}`}
            />
            {status === 'connected'
              ? 'Connected'
              : status === 'error'
                ? 'Connection failed'
                : status === 'disconnected'
                  ? 'Disconnected'
                  : 'Reading connection…'}
          </p>
          {status === 'connected' ? (
            <span className="text-muted">
              {connection?.accountId?.replace(/^(\d+)@c\.us$/, '+$1')}
            </span>
          ) : (
            <Action
              size="field"
              tone="outline"
              disabled={busy || (!status && !unreadable)}
              onClick={restart}
            >
              {status === 'disconnected' ? 'Connect' : 'Reconnect'}
            </Action>
          )}
        </div>
      )}
      {(unreadable || connection?.error) && (
        <p role="alert" className="text-bad">
          {unreadable || connection?.error}
        </p>
      )}
    </section>
  );
}
