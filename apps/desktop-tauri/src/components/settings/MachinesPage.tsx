import type { MachineSummary } from '@jian/protocol';
import { KeyRound, Plus, Server, Unplug } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useIsAdmin, useMachineActions, useMachines } from '../../hooks/useMachines';
import { when } from '../../lib/format';
import { cameWith } from '../../lib/machines';
import type { MachineToken } from '../../platform/machinesApi';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { hasPlatformLogo, PlatformLogo } from '../PlatformLogo';
import { RenameDialog } from '../RenameDialog';
import { MachineTokenDialog } from './MachineTokenDialog';
import { Group, Row } from './parts';

/** The computers connected to the gateway. Only who runs it connects one or takes one away. */
export function MachinesPage({ gatewayUrl }: { gatewayUrl: string }) {
  const { data: machines, error } = useMachines(gatewayUrl);
  const admin = useIsAdmin(gatewayUrl);
  const { issue, rotate, revoke } = useMachineActions(gatewayUrl);
  const [made, setMade] = useState<MachineToken | null>(null);
  // The machine stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<MachineSummary | null>(null);
  const [asking, setAsking] = useState<'name' | 'rotate' | 'revoke' | 'token' | null>(null);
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

  return (
    <Page
      title="Machines"
      intro="The computers connected to this gateway. Your agents work on them when a conversation says so."
    >
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {messageOf(error)}
        </p>
      ) : null}
      {machines && (machines.length > 0 || admin) ? (
        <Group title="Computers">
          {machines.map((machine) => (
            <Machine
              key={machine.id}
              machine={machine}
              admin={admin}
              onRotate={() => ask(machine, 'rotate')}
              onRevoke={() => ask(machine, 'revoke')}
            />
          ))}
          {admin ? (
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
          ) : null}
        </Group>
      ) : null}
      {machines?.length === 0 && !admin ? (
        <p className="text-sm text-muted">No machine is connected. An admin can connect one.</p>
      ) : null}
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
  admin,
  onRotate,
  onRevoke,
}: {
  machine: MachineSummary;
  admin: boolean;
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
      {admin ? (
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
      ) : null}
    </Row>
  );
}
