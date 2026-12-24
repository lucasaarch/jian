'use client';

import { Cloud, KeyRound, Laptop } from 'lucide-react';
import { useState } from 'react';
import {
  behind,
  type Machine,
  machineKind,
  machineSummary,
  updateWay,
  useMachineUpdate,
  versionLine,
} from '../../components/remote/machines';
import {
  Action,
  Overlay,
  OverlayActions,
  OverlayHeading,
  SettingsRow,
  StatusPill,
} from '../../kit';
import type { GatewayApi } from '../../lib/api';
import { CopyCommand } from './copy-command';

/** How the machine stands, in pills beside its name: presence, screen, release and OS. */
function MachinePills({ machine, version }: { machine: Machine; version: string | undefined }) {
  return (
    <>
      <StatusPill tone={machine.online ? 'good' : 'quiet'}>
        {machine.online ? 'Online' : 'Offline'}
      </StatusPill>
      {machine.online && machine.uiState === 'locked' && <StatusPill>Locked</StatusPill>}
      {machine.online && machine.uiState === 'display_asleep' && (
        <StatusPill>Display asleep</StatusPill>
      )}
      {machine.outdated ? (
        <StatusPill tone="bad">Update needed</StatusPill>
      ) : (
        behind(machine, version) && <StatusPill>Update available</StatusPill>
      )}
      {machineKind(machine) && <StatusPill>{machineKind(machine)}</StatusPill>}
    </>
  );
}

/**
 * One connected computer, a line: its name, whether it answers and whether it must be updated.
 * Everything else — how it stands, its release, updating it, its credentials, removing it — is
 * behind Configure. The computer the app runs on says so, and has its switch beside Configure;
 * the app keeps its credentials, so they are not offered here.
 */
export function MachineRow({
  api,
  machine,
  version,
  busy,
  onUpdated,
  onRotate,
  onRemove,
  ours,
}: {
  api: GatewayApi;
  machine: Machine;
  /** Given for the computer the app runs on. */
  ours?: boolean;
  /** This gateway's release, when it has one. */
  version: string | undefined;
  /** Another action on the machines is running. */
  busy: boolean;
  onUpdated: () => Promise<unknown>;
  onRotate: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <SettingsRow
        title={
          <span className="flex min-w-0 items-center gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-glass-hover text-muted">
              {ours ? (
                <Laptop size={16} strokeWidth={1.7} aria-hidden="true" />
              ) : (
                <Cloud size={16} strokeWidth={1.7} aria-hidden="true" />
              )}
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate">{machine.name}</span>
                {ours && <StatusPill>This computer</StatusPill>}
              </span>
              <span className="truncate text-xs text-muted">
                {machineKind(machine) || 'System details unavailable'}
              </span>
            </span>
          </span>
        }
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <StatusPill tone={machine.online ? 'good' : 'quiet'}>
            {machine.online ? 'Online' : 'Offline'}
          </StatusPill>
          {machine.outdated && <StatusPill tone="bad">Update needed</StatusPill>}
        </span>
        <Action
          tone="outline"
          size="small"
          aria-label={`Configure ${machine.name}`}
          onClick={() => setOpen(true)}
        >
          Configure
        </Action>
      </SettingsRow>
      <Overlay open={open} onOpenChange={setOpen} title={machine.name} size="form">
        <MachineSettings
          api={api}
          machine={machine}
          version={version}
          busy={busy}
          onUpdated={onUpdated}
          onRotate={onRotate}
          onRemove={onRemove}
          managed={Boolean(ours)}
          close={() => setOpen(false)}
        />
      </Overlay>
    </>
  );
}

function MachineSettings({
  api,
  machine,
  version,
  busy,
  onUpdated,
  onRotate,
  onRemove,
  managed,
  close,
}: {
  api: GatewayApi;
  machine: Machine;
  version: string | undefined;
  busy: boolean;
  onUpdated: () => Promise<unknown>;
  onRotate: () => void;
  onRemove: () => void;
  /** The app keeps this one registered and its token: removing or rotating it is the app's. */
  managed: boolean;
  close: () => void;
}) {
  const update = useMachineUpdate(api, machine, onUpdated);
  const way = updateWay(machine, version);

  return (
    <div className="grid w-full gap-5 overlay-body">
      <OverlayHeading>
        <div className="grid gap-2">
          <h2 className="truncate text-lg font-semibold tracking-tight">{machine.name}</h2>
        </div>
      </OverlayHeading>
      <span className="flex flex-wrap items-center gap-1.5">
        <MachinePills machine={machine} version={version} />
      </span>
      <p className="text-sm leading-relaxed text-muted">
        {machineSummary(machine)}
        {machine.version && ` ${versionLine(machine, version)}`}
      </p>
      {way === 'by-hand' && (
        <div className="grid gap-2">
          <p className="text-xs text-muted">
            It was not installed with npm, so it cannot update itself: run this on that computer.
          </p>
          <CopyCommand value="jian-remote update" label={`Copy the update for ${machine.name}`} />
        </div>
      )}
      {update.outcome && (
        <p
          role={update.outcome.ok ? 'status' : 'alert'}
          className={`text-sm ${update.outcome.ok ? 'text-ink' : 'text-bad'}`}
        >
          {update.outcome.message}
        </p>
      )}
      {update.error && (
        <p role="alert" className="text-sm text-bad">
          {update.error}
        </p>
      )}
      <OverlayActions>
        {!managed && (
          <>
            <Action tone="danger" className="bg-bad/10" disabled={busy} onClick={onRemove}>
              Remove
            </Action>
            <Action
              tone="outline"
              aria-label={`Rotate credentials for ${machine.name}`}
              disabled={busy}
              onClick={onRotate}
            >
              <KeyRound size={14} />
              Rotate
            </Action>
          </>
        )}
        <span className="flex-1" />
        <Action tone="quiet" onClick={close}>
          OK
        </Action>
        {way === 'remote' && (
          <Action
            tone="primary"
            busy={update.busy}
            disabled={!machine.online}
            title={machine.online ? undefined : 'It updates once it is connected.'}
            onClick={() => void update.update()}
          >
            Update
          </Action>
        )}
      </OverlayActions>
    </div>
  );
}
