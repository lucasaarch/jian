'use client';

import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useSshKeys } from '../../components/ssh-keys/keys';
import {
  Action,
  ConfirmDialog,
  EmptyState,
  Overlay,
  OverlayActions,
  OverlayHeading,
  PageHeading,
  SettingsGroup,
  SettingsPageSkeleton,
  SettingsRow,
  SettingsRowsSkeleton,
  StatusPill,
  TextField,
} from '../../kit';
import type { SshKey } from '../../lib/api';
import { useCopy } from '../../lib/copy';
import { date } from '../../lib/format';
import { useActions } from '../../lib/workspace';
import { CopyCommand } from './copy-command';

/** A couple of keys' shape: a name and its kind, when it was made, Copy and Delete. */
const KeyRowsWaiting = () => <SettingsRowsSkeleton count={2} pill description buttons={2} />;

/** The keys page before it can read its list: the keys' shape, then the row that creates one. */
export function SshKeysWaiting() {
  return (
    <SettingsPageSkeleton label="Loading keys…">
      <PageHeading title="SSH keys" description="Manage the keys agents use for Git and SSH." />
      <SettingsGroup>
        <KeyRowsWaiting />
      </SettingsGroup>
    </SettingsPageSkeleton>
  );
}

/**
 * The gateway's SSH keys, which every agent uses for Git and SSH: each a line whose public part
 * is copied with one press — nobody reads a key, it is only ever pasted elsewhere — one more to
 * create, and one to delete after its name is typed.
 */
export function SshKeysPage() {
  const { api, mutate, busy } = useActions();
  const { keys, loading, error, create, remove } = useSshKeys({ api, mutate });
  const [creating, setCreating] = useState(false);
  // The key asked about stays named while its dialog fades out.
  const [removing, setRemoving] = useState<SshKey>();
  const [asking, setAsking] = useState(false);
  const { copied, failed, copy } = useCopy();

  return (
    <>
      <PageHeading
        title="SSH keys"
        description="Manage the keys agents use for Git and SSH."
        actions={
          <Action tone="outline" size="field" onClick={() => setCreating(true)}>
            <Plus size={14} />
            Create
          </Action>
        }
      />
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
      {(loading && !error) || keys.length > 0 ? (
        <SettingsGroup loading={loading && !error && 'Loading keys…'}>
          {loading && !error && <KeyRowsWaiting />}
          {keys.map((key) => (
            <SettingsRow
              key={key.id}
              title={
                <span className="flex min-w-0 items-center gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-glass-hover text-muted">
                    <KeyRound size={16} strokeWidth={1.7} aria-hidden="true" />
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate">{key.name}</span>
                    <StatusPill>Ed25519</StatusPill>
                  </span>
                </span>
              }
              description={
                failed === key.id ? (
                  <span role="alert" className="text-bad">
                    The clipboard was refused; copy it from the gateway's web panel.
                  </span>
                ) : (
                  `Created ${date(key.createdAt)}`
                )
              }
            >
              <Action
                tone="outline"
                size="small"
                aria-label={`Copy the public key of ${key.name}`}
                onClick={() => void copy(key.id, key.publicKey)}
              >
                {copied === key.id ? <Check size={13} /> : <Copy size={13} />}
                {copied === key.id ? 'Copied' : 'Copy'}
              </Action>
              <Action
                tone="danger"
                size="small"
                className="border border-bad/40"
                aria-label={`Delete ${key.name}`}
                disabled={busy}
                onClick={() => {
                  setRemoving(key);
                  setAsking(true);
                }}
              >
                <Trash2 size={13} />
                Delete
              </Action>
            </SettingsRow>
          ))}
        </SettingsGroup>
      ) : !error ? (
        <EmptyState
          icon={<KeyRound size={18} aria-hidden="true" />}
          title="No SSH keys yet"
          description="Create a key pair for agents to use with Git and other SSH services."
        />
      ) : null}
      <NewKey open={creating} onOpenChange={setCreating} create={create} busy={busy} />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Delete ${removing?.name ?? ''}?`}
        phrase={removing?.name ?? ''}
        action="Delete key"
        busy={busy}
        run={async () => {
          if (removing && (await remove(removing))) setAsking(false);
        }}
      >
        Its private part is gone for every agent, and whatever trusts the key stops letting them in.
        This cannot be undone.
      </ConfirmDialog>
    </>
  );
}

/** Names a new key, then shows its public part once it exists, to be added where it is needed. */
function NewKey({
  open,
  onOpenChange,
  create,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  create: (name: string) => Promise<SshKey | undefined>;
  busy: boolean;
}) {
  const [name, setName] = useState('');
  const [created, setCreated] = useState<SshKey>();

  // Closing forgets the key just shown, so the next opening asks for a name again.
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) setCreated(undefined);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = await create(name);
    if (key) {
      setName('');
      setCreated(key);
    }
  };

  const title = created ? `${created.name} created` : 'Create SSH key';

  return (
    <Overlay open={open} onOpenChange={close} title={title} size="form">
      {created ? (
        <PublicKey title={title} sshKey={created} done={() => close(false)} />
      ) : (
        <form onSubmit={submit} className="grid w-full gap-5 overlay-body">
          <OverlayHeading>
            <div className="grid gap-1">
              <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
            </div>
          </OverlayHeading>
          <p className="text-sm text-muted">
            The gateway makes an Ed25519 key and keeps its private part encrypted.
          </p>
          <TextField
            label="Key name"
            hint="A label that tells you where this key is used."
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="GitHub"
            required
            autoComplete="off"
          />
          <OverlayActions>
            <Action tone="quiet" onClick={() => close(false)}>
              Cancel
            </Action>
            <Action tone="primary" type="submit" busy={busy} disabled={!name.trim()}>
              Create key
            </Action>
          </OverlayActions>
        </form>
      )}
    </Overlay>
  );
}

/** A key's public part, to read and copy into what should trust the agents. */
function PublicKey({ title, sshKey, done }: { title: string; sshKey: SshKey; done: () => void }) {
  return (
    <div className="grid w-full gap-5 overlay-body">
      <OverlayHeading>
        <div className="grid gap-1">
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        </div>
      </OverlayHeading>
      <p className="text-sm text-muted">
        Add this public key to the Git or SSH service that should trust your agents.
      </p>
      <CopyCommand value={sshKey.publicKey} label="Copy public key" />
      <p className="font-mono text-xs text-muted">{sshKey.fingerprint}</p>
      <OverlayActions>
        <Action tone="primary" onClick={done}>
          OK
        </Action>
      </OverlayActions>
    </div>
  );
}
