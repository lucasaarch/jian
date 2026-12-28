'use client';

import { X } from 'lucide-react';
import { useState } from 'react';
import { BotAvatar } from '../components/avatar/BotAvatar';
import { BotPicker } from '../components/avatar/studio/BotPicker';
import { Action, iconButton, Overlay, OverlayActions, OverlayHeading, TextField } from '../kit';
import { capitalizeAgentName } from '../lib/agents/name';
import type { Profile } from '../lib/api';
import { type Bot, botOf, defaultBot, encodeBot } from '../lib/bot/descriptor';
import { useCreateProfile } from '../lib/create-profile';

export function CreateAgentDialog({
  open,
  cancel,
  created,
}: {
  open: boolean;
  cancel: () => void;
  created: (profile: Profile) => void;
}) {
  const { create, busy, error } = useCreateProfile(created);
  return (
    <BotDialog
      open={open}
      cancel={cancel}
      busy={busy}
      error={error}
      submit={(name, bot) =>
        void create({ name: capitalizeAgentName(name), avatar: encodeBot(bot) })
      }
    />
  );
}

export function BotDialog({
  open,
  cancel,
  busy,
  error,
  submit,
  profile,
  closed,
}: {
  open: boolean;
  cancel: () => void;
  busy: boolean;
  error?: string;
  submit: (name: string, bot: Bot, avatarChanged: boolean) => void;
  profile?: Profile;
  closed?: () => void;
}) {
  const [initial] = useState(() => (profile ? botOf(profile) : defaultBot));
  const [name, setName] = useState(profile?.name ?? '');
  const [bot, setBot] = useState<Bot>(initial);
  const title = profile ? 'Edit bot' : 'Create new bot';
  const avatarChanged = bot.color !== initial.color || bot.shape !== initial.shape;
  const valid = Boolean(name.trim()) && (!profile || name.trim() !== profile.name || avatarChanged);

  return (
    <Overlay
      open={open}
      onOpenChange={(next) => !next && !busy && cancel()}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setName(profile?.name ?? '');
          setBot(initial);
          closed?.();
        }
      }}
      title={title}
      size="compact"
      dismissible={!busy}
    >
      <OverlayHeading>
        <div className="relative flex w-full items-center justify-center">
          <span className="text-lg font-semibold tracking-tight">{title}</span>
          <button
            type="button"
            aria-label="Close"
            className={`${iconButton} absolute right-0`}
            disabled={busy}
            onClick={cancel}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </OverlayHeading>
      <form
        className="overlay-body grid justify-items-center gap-4 pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || busy) return;
          submit(name.trim(), bot, avatarChanged);
        }}
      >
        <div className="size-20">
          <BotAvatar bot={bot} live />
        </div>
        <div className="w-full">
          <TextField
            label="Name"
            placeholder="Give your bot a name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            autoComplete="off"
            disabled={busy}
          />
        </div>
        <div inert={busy} className="grid w-full gap-2">
          <p className="text-[13px] font-medium text-ink">Avatar</p>
          <BotPicker bot={bot} onChange={setBot} />
        </div>
        {error && (
          <p role="alert" className="w-full text-sm text-bad">
            {error}
          </p>
        )}
        <OverlayActions>
          <div className="grid w-full grid-cols-2 gap-2">
            <Action type="button" tone="glass" className="w-full" disabled={busy} onClick={cancel}>
              Cancel
            </Action>
            <Action tone="primary" type="submit" className="w-full" busy={busy} disabled={!valid}>
              {profile ? 'Save' : 'Create'}
            </Action>
          </div>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
