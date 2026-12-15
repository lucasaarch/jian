import { Menu } from '@base-ui/react/menu';
import { CircleStop, Unplug } from 'lucide-react';
import type { Channel, ChannelChanges } from '../../api/channels';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';
import { ChannelIcon } from './ChannelIcon';
import { ChannelToggle } from './ChannelToggle';
import { channelLabel, channelTypeLabel } from './channelLabels';
import { useWhatsAppConnection, WhatsAppConnection } from './WhatsAppConnection';

export function ChannelDetail({
  agent,
  channel,
  onBack,
  onDisconnect,
  busy,
  error,
  onChange,
}: {
  agent: WorkspaceAgent;
  channel: Channel;
  onBack: () => void;
  onDisconnect: () => void;
  busy: boolean;
  error?: string;
  onChange: (changes: ChannelChanges) => void;
}) {
  const connection = useWhatsAppConnection(agent.gatewayId, agent.id, channel);
  const canStop = connection.enabled && connection.status && connection.status !== 'disconnected';
  return (
    <Page
      title={channelTypeLabel(channel.type) ?? channelLabel(channel)}
      leading={<ChannelIcon type={channel.type} />}
      byline={channel.handle}
      outer={{ label: 'Channels', onGo: onBack }}
      actions={
        <RowContextMenu
          label="Channel actions"
          tooltip="Channel actions"
          className="relative"
          items={
            <>
              {canStop ? (
                <>
                  <Menu.Item
                    className={rowMenuItem}
                    disabled={busy || connection.pending}
                    onClick={connection.stop}
                  >
                    <CircleStop size={15} aria-hidden="true" />
                    Stop connection
                  </Menu.Item>
                  <Menu.Separator className="my-1 border-t border-glass-edge" />
                </>
              ) : null}
              <Menu.Item
                className={`${rowMenuItem} text-bad-ink`}
                disabled={busy || connection.pending}
                onClick={onDisconnect}
              >
                <Unplug size={15} aria-hidden="true" />
                Disconnect channel…
              </Menu.Item>
            </>
          }
        >
          {(trigger) => trigger}
        </RowContextMenu>
      }
    >
      {connection.enabled ? <WhatsAppConnection connection={connection} /> : null}
      <section className="grid gap-3">
        <h2 className="text-sm font-semibold">Access</h2>
        <Card padding="none" className="divide-y divide-glass-edge">
          <div className="px-4 py-3">
            <ChannelToggle
              label="Enabled"
              description="Receive messages through this channel."
              checked={channel.enabled}
              disabled={busy}
              onChange={(enabled) => onChange({ enabled })}
            />
          </div>
          <div className="px-4 py-3">
            <ChannelToggle
              label="Allow all contacts"
              description="Automatically approve new contacts, including access to agent tools."
              checked={channel.allowAllContacts}
              disabled={busy}
              onChange={(allowAllContacts) => onChange({ allowAllContacts })}
            />
          </div>
        </Card>
        {error ? (
          <p role="alert" className="text-bad">
            {error}
          </p>
        ) : null}
      </section>
      {channel.webhookPath ? (
        <section className="grid gap-3">
          <h2 className="text-sm font-semibold">Webhook path</h2>
          <Card className="wrap-anywhere text-sm text-muted">
            <code>{channel.webhookPath}</code>
          </Card>
        </section>
      ) : null}
    </Page>
  );
}
