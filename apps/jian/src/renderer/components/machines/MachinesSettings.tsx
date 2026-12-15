import { Monitor, Plus, Server, Terminal } from 'lucide-react';
import { useId, useState } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import jianLogo from '../../assets/jian.svg?no-inline';
import type { WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { GatewayStatus } from '../ui/GatewayStatus';
import { Page } from '../ui/Page';
import { GatewayConnectionDialog } from './GatewayConnectionDialog';
import { useMachineAction } from './useMachineAction';

const connectionOptions = [
  {
    name: 'Jian Remote',
    icon: <Terminal size={18} aria-hidden="true" />,
    description: 'Give a gateway remote access to a Linux machine. The binary runs without agents.',
    availability: 'Pairing unavailable',
  },
  {
    name: 'Self-hosted Gateway',
    icon: <Server size={18} aria-hidden="true" />,
    description: 'Connect a gateway you run to use its agents and conversations from this app.',
    availability: undefined,
  },
  {
    name: 'Jian Cloud',
    icon: <img src={jianLogo} alt="" width={24} height={24} className="size-6 dark:invert" />,
    description: 'A hosted gateway with its own agents, managed by Jian.',
    availability: 'Coming soon',
  },
] as const;

export function MachinesSettings({ gateways }: { gateways: WorkspaceGateway[] }) {
  const optionsId = useId();
  const connectionsId = useId();
  const [dialog, setDialog] = useState<'connect' | GatewayConnection | null>(null);
  const restart = useMachineAction();
  const logs = useMachineAction();
  const closeDialog = () => setDialog(null);

  return (
    <Page title="Machines" intro="Connect to your agents and manage the machines they can use.">
      <section aria-labelledby={optionsId} className="@container grid gap-3">
        <h2 id={optionsId} className="text-sm font-semibold">
          Connection options
        </h2>
        <div className="grid gap-3 @xl:grid-cols-3">
          {connectionOptions.map(({ name, icon, description, availability }) => (
            <Card key={name} as="article" className="flex flex-col items-start gap-3">
              <span className="grid size-9 place-items-center rounded-control bg-glass-hover text-ink">
                {icon}
              </span>
              <div className="grid flex-1 content-start gap-1">
                <h3 className="text-sm font-semibold">{name}</h3>
                <p className="text-sm leading-relaxed text-muted">{description}</p>
              </div>
              {availability ? (
                <p className="flex min-h-8 items-center text-xs text-muted">{availability}</p>
              ) : (
                <Button type="button" size="field" onClick={() => setDialog('connect')}>
                  <Plus size={14} aria-hidden="true" />
                  Connect gateway
                </Button>
              )}
            </Card>
          ))}
        </div>
      </section>
      <section aria-labelledby={connectionsId} className="grid gap-3">
        <h2 id={connectionsId} className="text-sm font-semibold">
          Saved connections
        </h2>
        <Card padding="none">
          <ul className="divide-y divide-glass-edge" aria-live="polite">
            {gateways.map(({ connection, status, agents, pending, retry }) => {
              const local = connection.kind === 'local';
              const Icon = local ? Monitor : Server;
              const name = local ? 'This device' : connection.name;
              const count = agents.length;
              return (
                <li
                  key={connection.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3"
                >
                  <Icon size={17} className="shrink-0 text-muted" aria-hidden="true" />
                  <div className="min-w-0 flex-1 basis-32">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <strong className="text-sm font-medium wrap-anywhere">{name}</strong>
                      <GatewayStatus status={local && restart.busy ? 'connecting' : status} />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted" title={connection.url}>
                      {local ? 'Managed by this app' : connection.url}
                      {status === 'connected' && !pending && !retry
                        ? ` · ${count} ${count === 1 ? 'agent' : 'agents'}`
                        : null}
                    </p>
                  </div>
                  {local ? (
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        size="field"
                        variant="ghost"
                        disabled={logs.busy}
                        onClick={() => void logs.run(() => window.jian.openLocalGatewayLogs())}
                      >
                        Open logs
                      </Button>
                      <Button
                        type="button"
                        size="field"
                        variant="ghost"
                        disabled={restart.busy || status === 'connecting'}
                        onClick={() => void restart.run(() => window.jian.restartGateway())}
                      >
                        {restart.busy ? 'Restarting…' : 'Restart gateway'}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="field"
                      variant="ghost"
                      aria-label={`Disconnect ${name}`}
                      onClick={() => setDialog(connection)}
                    >
                      Disconnect
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {gateways.length === 0 ? (
            <EmptyState
              placement="section"
              icon={Server}
              title="No saved connections"
              description="Connect a gateway to see it here."
            />
          ) : null}
        </Card>
        {[restart.error, logs.error].filter(Boolean).map((error) => (
          <p key={error} role="alert" className="text-sm text-bad">
            {error}
          </p>
        ))}
      </section>
      {dialog ? (
        <GatewayConnectionDialog
          connection={dialog === 'connect' ? undefined : dialog}
          onConnect={(input) => window.jian.connectGateway(input)}
          onDisconnect={(id) => window.jian.disconnectGateway(id)}
          onClose={closeDialog}
        />
      ) : null}
    </Page>
  );
}
