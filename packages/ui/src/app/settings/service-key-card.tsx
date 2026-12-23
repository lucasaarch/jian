'use client';

import { Menu } from '@base-ui/react/menu';
import type { ServiceAccount } from '@jian/contracts';
import { Check, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  Action,
  ConfirmDialog,
  iconButton,
  MenuEntry,
  menuPopup,
  Overlay,
  OverlayActions,
  OverlayHeading,
  RenameDialog,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  TextField,
} from '../../kit';
import { date } from '../../lib/format';
import { ProviderCard } from './provider-card';
import { ProviderTitle } from './provider-title';

type Status = { configured: boolean; updatedAt?: string; accounts: ServiceAccount[] };
export type ServiceChange<S> = (action: () => Promise<S>, done: string) => Promise<boolean>;
export type Service<S extends Status> = {
  kind: 'tavily' | 'brave' | 'typesafe';
  vendor: string;
  source: string;
  description: string;
  provider: ServiceAccount['provider'];
  load: () => Promise<S>;
  add: (name: string, key: string) => Promise<unknown>;
  removeAccount: (id: string) => Promise<unknown>;
  activateAccount: (id: string) => Promise<unknown>;
  renameAccount: (id: string, name: string) => Promise<unknown>;
};

export function ServiceRow<S extends Status>({
  service,
  status,
  change,
  busy,
}: {
  service: Service<S>;
  status: S | undefined;
  change: ServiceChange<S>;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<ServiceAccount>();
  const [removing, setRemoving] = useState<ServiceAccount>();
  const connected = Boolean(status?.accounts.length);
  const refresh = (action: () => Promise<unknown>, done: string) =>
    change(async () => {
      await action();
      return service.load();
    }, done);
  return (
    <>
      <ProviderCard
        kind={service.kind}
        name={service.vendor}
        state={connected ? 'connected' : undefined}
        onConfigure={() => setOpen(true)}
      />
      <Overlay open={open} onOpenChange={setOpen} title={service.vendor} size="form">
        <ServiceAccountsForm
          service={service}
          status={status}
          busy={busy}
          refresh={refresh}
          close={() => setOpen(false)}
          rename={setRenaming}
          remove={setRemoving}
        />
      </Overlay>
      {renaming && (
        <RenameDialog
          open
          onOpenChange={(next) => !next && setRenaming(undefined)}
          name={renaming.name}
          renaming={{
            what: 'account',
            maxLength: 60,
            rename: async (name) =>
              refresh(() => service.renameAccount(renaming.id, name), 'Account renamed.'),
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(next) => !next && setRemoving(undefined)}
        title={`Remove ${removing?.name ?? 'account'}?`}
        phrase={removing?.name ?? ''}
        action="Remove account"
        busy={busy}
        run={async () => {
          if (
            removing &&
            (await refresh(() => service.removeAccount(removing.id), 'Account removed.'))
          )
            setRemoving(undefined);
        }}
      >
        Its credential is deleted from the gateway. If it is active, another saved account becomes
        active.
      </ConfirmDialog>
    </>
  );
}

function ServiceAccountsForm<S extends Status>({
  service,
  status,
  busy,
  refresh,
  close,
  rename,
  remove,
}: {
  service: Service<S>;
  status: S | undefined;
  busy: boolean;
  refresh: (action: () => Promise<unknown>, done: string) => Promise<boolean>;
  close: () => void;
  rename: (account: ServiceAccount) => void;
  remove: (account: ServiceAccount) => void;
}) {
  const [adding, setAdding] = useState(!status?.accounts.length);
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || !key.trim()) return;
    if (await refresh(() => service.add(name.trim(), key.trim()), `${name.trim()} added.`)) {
      setName('');
      setKey('');
      setAdding(false);
    }
  };
  return (
    <div className="grid w-full gap-5 overlay-body">
      <OverlayHeading>
        <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
          <ProviderTitle kind={service.kind}>{service.vendor}</ProviderTitle>
          {status?.accounts.length ? <StatusPill tone="good">Connected</StatusPill> : null}
        </h2>
      </OverlayHeading>
      <p className="text-sm leading-relaxed text-muted">{service.description}</p>
      {status?.accounts.length ? (
        <SettingsGroup title="Accounts" note="Runs use the active one">
          {status.accounts.map((account) => (
            <SettingsRow
              key={account.id}
              title={
                <span className="flex items-center gap-2">
                  <span>{account.name}</span>
                  {account.active && <StatusPill tone="good">Active</StatusPill>}
                </span>
              }
              description={`Key saved on ${date(account.updatedAt)}`}
            >
              <Menu.Root>
                <Menu.Trigger aria-label={`Actions for ${account.name}`} className={iconButton}>
                  <Ellipsis size={15} aria-hidden="true" />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner align="end" sideOffset={6} className="z-50">
                    <Menu.Popup className={menuPopup}>
                      {!account.active && (
                        <MenuEntry
                          icon={<Check size={14} />}
                          onClick={() =>
                            void refresh(
                              () => service.activateAccount(account.id),
                              `${account.name} is now active.`,
                            )
                          }
                        >
                          Make active
                        </MenuEntry>
                      )}
                      <MenuEntry icon={<Pencil size={14} />} onClick={() => rename(account)}>
                        Rename
                      </MenuEntry>
                      <MenuEntry icon={<Trash2 size={14} />} danger onClick={() => remove(account)}>
                        Remove
                      </MenuEntry>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            </SettingsRow>
          ))}
        </SettingsGroup>
      ) : null}
      {adding ? (
        <form className="grid gap-3" onSubmit={submit}>
          <TextField
            label="Account name"
            value={name}
            maxLength={60}
            required
            onChange={(event) => setName(event.target.value)}
          />
          <TextField
            label={`${service.vendor} key`}
            hint={`A key from ${service.source}. What you save here is never shown again.`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <OverlayActions>
            {status?.accounts.length ? (
              <Action tone="quiet" onClick={() => setAdding(false)} disabled={busy}>
                Cancel
              </Action>
            ) : null}
            <Action tone="primary" type="submit" busy={busy} disabled={!name.trim() || !key.trim()}>
              Add account
            </Action>
          </OverlayActions>
        </form>
      ) : (
        <OverlayActions>
          <Action tone="outline" onClick={() => setAdding(true)} disabled={busy}>
            <Plus size={14} aria-hidden="true" />
            Add another account
          </Action>
          <span className="flex-1" />
          <Action tone="outline" onClick={close}>
            OK
          </Action>
        </OverlayActions>
      )}
    </div>
  );
}
