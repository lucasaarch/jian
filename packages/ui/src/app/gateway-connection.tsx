'use client';

import { Laptop, Plus, Server } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  Action,
  ConfirmDialog,
  Overlay,
  OverlayActions,
  OverlayHeading,
  PageHeading,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  TextField,
} from '../kit';

/** A gateway the host keeps, as its settings show it. */
export type GatewayInfo = {
  id: string;
  /** What it is called: this computer, or the host it answers at. */
  name: string;
  /** The one the app runs on this computer: it is never removed. */
  local: boolean;
  url: string;
  version?: string;
  /** How it stands, in a word or two: "Connected", "Not answering". */
  state: string;
};

/** What the host does with a gateway it keeps; a token never comes back to the window. */
export type GatewayActions = {
  replaceToken: (id: string, token: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  remove: (id: string) => Promise<void>;
};

/** All gateways kept by the desktop app, managed from its App settings. */
export function GatewaysPage({
  gateways,
  activeGatewayId,
  onAdd,
  onSelect,
}: {
  gateways: readonly { info: GatewayInfo; actions?: GatewayActions }[];
  activeGatewayId?: string;
  onAdd?: () => void;
  onSelect?: (id: string) => void;
}) {
  return (
    <>
      <PageHeading
        title="Gateways"
        description="Manage the gateways connected to this desktop app."
        actions={
          onAdd && (
            <Action tone="outline" size="field" onClick={onAdd}>
              <Plus size={14} />
              Connect
            </Action>
          )
        }
      />
      {gateways.length > 0 && (
        <SettingsGroup>
          {gateways.map((item) => (
            <GatewayConnection
              key={item.info.id}
              gateway={item.info}
              host={item.actions}
              active={item.info.id === activeGatewayId}
              onSelect={onSelect}
            />
          ))}
        </SettingsGroup>
      )}
    </>
  );
}

/**
 * How the app reaches the gateway in use, a line each: where it answers, and its release with
 * how it stands. For one elsewhere, its token and its removal from the app are behind Configure.
 */
export function GatewayConnection({
  gateway,
  host,
  active,
  onSelect,
}: {
  gateway: GatewayInfo;
  host?: GatewayActions;
  active: boolean;
  onSelect?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const details = [
    gateway.local ? 'Runs on this computer.' : gateway.url || 'Starting…',
    gateway.version ?? 'Development build',
  ].join(' · ');

  return (
    <>
      <SettingsRow
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-glass-hover text-muted">
              {gateway.local ? (
                <Laptop size={16} strokeWidth={1.7} aria-hidden="true" />
              ) : (
                <Server size={16} strokeWidth={1.7} aria-hidden="true" />
              )}
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="truncate">{gateway.name}</span>
              {gateway.local && <StatusPill>This computer</StatusPill>}
              {active && <StatusPill>In use</StatusPill>}
              <StatusPill tone={gateway.state === 'Connected' ? 'good' : 'quiet'}>
                {gateway.state}
              </StatusPill>
            </span>
          </span>
        }
        description={details}
      >
        {!active && onSelect && (
          <Action tone="outline" size="small" onClick={() => onSelect(gateway.id)}>
            Use gateway
          </Action>
        )}
        {!gateway.local && host && (
          <Action
            tone="outline"
            size="small"
            aria-label={`Configure ${gateway.name}`}
            onClick={() => setOpen(true)}
          >
            Configure
          </Action>
        )}
      </SettingsRow>
      <Overlay open={open} onOpenChange={setOpen} title={gateway.name} size="form">
        {host && (
          <Credentials
            gateway={gateway}
            host={host}
            close={() => setOpen(false)}
            remove={() => setAsking(true)}
          />
        )}
      </Overlay>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Remove ${gateway.name}?`}
        phrase={gateway.name}
        action="Remove gateway"
        busy={removing}
        run={async () => {
          setRemoving(true);
          await host?.remove(gateway.id);
          setRemoving(false);
          setAsking(false);
          setOpen(false);
        }}
      >
        The app forgets it and its token on this computer. The gateway and everything on it stay on
        the server; connect it again whenever you like.
      </ConfirmDialog>
    </>
  );
}

/** The gateway's host token to replace, checked with it before it is kept, and its removal. */
function Credentials({
  gateway,
  host,
  close,
  remove,
}: {
  gateway: GatewayInfo;
  host: GatewayActions;
  close: () => void;
  remove: () => void;
}) {
  const [token, setToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState('');

  const replace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setReplacing(true);
    setError('');
    const result = await host.replaceToken(gateway.id, token);
    setReplacing(false);
    if (result.ok) close();
    else setError(result.error);
  };

  return (
    <form className="grid w-full gap-5 overlay-body" onSubmit={replace}>
      <OverlayHeading>
        <div className="grid gap-1.5">
          <h2 className="truncate text-lg font-semibold tracking-tight">{gateway.name}</h2>
        </div>
      </OverlayHeading>
      <p className="text-sm leading-relaxed text-muted">
        A new host token, after rotating it on the server: the app checks it with the gateway before
        it keeps it.
      </p>
      <TextField
        label="Host token"
        type="password"
        required
        autoComplete="off"
        spellCheck={false}
        value={token}
        onChange={(event) => setToken(event.target.value)}
      />
      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      )}
      <OverlayActions>
        <Action tone="danger" className="bg-bad/10" disabled={replacing} onClick={remove}>
          Remove
        </Action>
        <span className="flex-1" />
        <Action tone="quiet" onClick={close} disabled={replacing}>
          Cancel
        </Action>
        <Action tone="primary" type="submit" busy={replacing} disabled={!token}>
          Replace
        </Action>
      </OverlayActions>
    </form>
  );
}
