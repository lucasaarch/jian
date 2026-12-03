import type { DeviceSummary, MachineSummary } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Plus, Server, Smartphone, Trash2, Unplug } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import {
  useDevices,
  useMachineActions,
  useMachines,
  useRemoveDevice,
} from '../../hooks/useMachines';
import { useTauri } from '../../hooks/useTauri';
import { when } from '../../lib/format';
import { cameWith } from '../../lib/machines';
import { askComputer, computerAllowed } from '../../platform/desktop';
import type { MachineToken } from '../../platform/machinesApi';
import { ActionMenu } from '../ActionMenu';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { hasPlatformLogo, PlatformLogo } from '../PlatformLogo';
import { RenameDialog } from '../RenameDialog';
import { MachineTokenDialog } from './MachineTokenDialog';
import { Group, Row } from './parts';

/**
 * The computers and phones connected to the gateway. The home's owner connects a computer or
 * takes either away. `thisMachineId` is the machine this app is, once it is one.
 */
export function MachinesPage({
  gatewayUrl,
  thisMachineId = null,
}: {
  gatewayUrl: string;
  thisMachineId?: string | null;
}) {
  const { data: machines, error } = useMachines(gatewayUrl);
  const { data: devices, error: devicesError } = useDevices(gatewayUrl);
  const removeDevice = useRemoveDevice(gatewayUrl);
  const [leaving, setLeaving] = useState<DeviceSummary | null>(null);
  const { issue, rotate, revoke } = useMachineActions(gatewayUrl);
  const [made, setMade] = useState<MachineToken | null>(null);
  // The machine stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<MachineSummary | null>(null);
  const [asking, setAsking] = useState<'name' | 'rotate' | 'revoke' | 'token' | 'remove' | null>(
    null,
  );
  const ask = (machine: MachineSummary, what: 'rotate' | 'revoke') => {
    setChosen(machine);
    setAsking(what);
  };
  const show = (token: MachineToken) => {
    setMade(token);
    setAsking('token');
  };
  const onOpenChange = (open: boolean) => {
    if (!open) setAsking(null);
  };
  const { platform } = useTauri();

  return (
    <Page
      title="Devices and machines"
      intro="The computers and phones connected to this gateway. Your agents work on the computers when a conversation says so."
    >
      {error || devicesError ? (
        <p role="alert" className="text-sm text-bad">
          {messageOf(error ?? devicesError)}
        </p>
      ) : null}
      {machines ? (
        <Group title="Computers">
          {machines.map((machine) => (
            <Machine
              key={machine.id}
              machine={machine}
              isThisComputer={machine.id === thisMachineId}
              onRotate={() => ask(machine, 'rotate')}
              onRevoke={() => ask(machine, 'revoke')}
            />
          ))}
          <button
            type="button"
            onClick={() => setAsking('name')}
            className="flex h-14 items-center gap-4 px-5 text-left text-sm transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <span className="grid w-6 shrink-0 place-items-center text-muted">
              <Plus size={15} aria-hidden="true" />
            </span>
            Connect a machine
          </button>
        </Group>
      ) : null}
      {thisMachineId && platform === 'macos' ? <ThisComputer /> : null}
      {devices?.some(({ revoked }) => !revoked) ? (
        <Group title="Phones">
          {devices
            .filter(({ revoked }) => !revoked)
            .map((device) => (
              <Phone
                key={device.id}
                device={device}
                onRemove={() => {
                  setLeaving(device);
                  setAsking('remove');
                }}
              />
            ))}
        </Group>
      ) : null}
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Remove ${leaving?.name ?? ''}?`}
        text="Its token stops working at once. Pair it again to use the app on it."
        action="Remove"
        busy={removeDevice.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (leaving) removeDevice.mutate(leaving.id, { onSuccess: () => setAsking(null) });
        }}
      />
      <RenameDialog
        open={asking === 'name'}
        title="Connect a machine"
        name=""
        placeholder="What you call it"
        maxLength={80}
        action="Continue"
        busy={issue.isPending}
        onOpenChange={onOpenChange}
        onRename={(name) => issue.mutate(name, { onSuccess: show })}
      />
      <ConfirmDialog
        open={asking === 'rotate'}
        title={`Make a new token for ${chosen?.name ?? ''}?`}
        text="The token it has stops working at once, and it is cut off until it is given the new one."
        action="Make a new token"
        busy={rotate.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (chosen) rotate.mutate(chosen.id, { onSuccess: show });
        }}
      />
      <ConfirmDialog
        open={asking === 'revoke'}
        title={`Disconnect ${chosen?.name ?? ''}?`}
        text="It is cut off at once, with what agents are doing on it. It stays in the list, and a new token connects it again."
        action="Disconnect"
        busy={revoke.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (chosen) revoke.mutate(chosen.id, { onSuccess: () => setAsking(null) });
        }}
      />
      <MachineTokenDialog
        open={asking === 'token'}
        gatewayUrl={gatewayUrl}
        made={made}
        connected={cameWith(made, machines)}
        onOpenChange={onOpenChange}
      />
    </Page>
  );
}

function about({ status, lastSeenAt }: MachineSummary): string | null {
  if (status === 'online') return null;
  if (status === 'revoked') return 'Disconnected. It needs a new token to connect again.';
  return lastSeenAt ? `Last seen ${when(lastSeenAt)}` : 'Never connected';
}

function Machine({
  machine,
  isThisComputer,
  onRotate,
  onRevoke,
}: {
  machine: MachineSummary;
  isThisComputer: boolean;
  onRotate: () => void;
  onRevoke: () => void;
}) {
  const { name, status, os, system, hostname } = machine;
  const what = [system, hostname === name ? null : hostname].filter(Boolean).join(', ');
  const seen = about(machine);

  return (
    <Row
      icon={
        <span className="grid size-6 shrink-0 place-items-center">
          {hasPlatformLogo(os) ? (
            <PlatformLogo os={os} />
          ) : (
            <Server size={18} strokeWidth={1.75} aria-hidden="true" />
          )}
        </span>
      }
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{name}</span>
          {isThisComputer ? (
            <span className="shrink-0 rounded-full bg-glass-hover px-2 py-0.5 text-[11px] text-muted">
              This computer
            </span>
          ) : null}
          {status === 'online' ? (
            <span className="shrink-0 rounded-full bg-good/15 px-2 py-0.5 text-[11px] text-good">
              Online
            </span>
          ) : null}
        </span>
      }
      note={
        <>
          {what ? <p>{what}</p> : null}
          {seen ? <p>{seen}</p> : null}
        </>
      }
    >
      <div className="-mr-2">
        <ActionMenu
          label={`More about ${name}`}
          actions={[
            { label: 'New token', icon: KeyRound, onSelect: onRotate },
            ...(status === 'revoked'
              ? []
              : [{ label: 'Disconnect', icon: Unplug, danger: true, onSelect: onRevoke }]),
          ]}
        />
      </div>
    </Row>
  );
}

const permissions = [
  {
    permission: 'screen',
    title: 'Screen Recording',
    note: 'Your agents see the screen.',
  },
  {
    permission: 'input',
    title: 'Accessibility',
    note: 'Your agents move the pointer and type. Press Escape to take your computer back.',
  },
] as const;

/** What macOS lets agents do on this computer, and where the person allows it. */
function ThisComputer() {
  const { data: allowed } = useQuery({
    queryKey: ['desktop', 'computerAllowed'],
    queryFn: computerAllowed,
    // Allowed in the system's settings, then back to the app.
    refetchOnWindowFocus: true,
  });

  return (
    <Group title="This computer" note="What macOS lets your agents do here.">
      {permissions.map(({ permission, title, note }) => (
        <Row key={permission} title={title} note={note}>
          {allowed?.[permission] ? (
            <span className="text-[13px] text-good">Allowed</span>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!allowed}
              onClick={() =>
                void askComputer(permission).catch((error: unknown) =>
                  console.error('macOS was not asked.', error),
                )
              }
            >
              Allow
            </Button>
          )}
        </Row>
      ))}
    </Group>
  );
}

function Phone({ device, onRemove }: { device: DeviceSummary; onRemove: () => void }) {
  const { name, platform, lastSeenAt } = device;
  const kind = platform === 'ios' ? 'iPhone' : platform === 'android' ? 'Android' : null;
  return (
    <Row
      icon={
        <span className="grid size-6 shrink-0 place-items-center text-muted">
          <Smartphone size={18} strokeWidth={1.75} aria-hidden="true" />
        </span>
      }
      title={name}
      note={
        <>
          {kind ? <p>{kind}</p> : null}
          <p>{lastSeenAt ? `Last seen ${when(lastSeenAt)}` : 'Never opened'}</p>
        </>
      }
    >
      <div className="-mr-2">
        <ActionMenu
          label={`More about ${name}`}
          actions={[{ label: 'Remove', icon: Trash2, danger: true, onSelect: onRemove }]}
        />
      </div>
    </Row>
  );
}
