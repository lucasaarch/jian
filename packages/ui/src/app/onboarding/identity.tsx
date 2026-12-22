'use client';

import { Palette } from 'lucide-react';
import { useState } from 'react';
import { BotAvatar } from '../../components/avatar/BotAvatar';
import { BotStudio } from '../../components/avatar/studio/BotStudio';
import { Action } from '../../kit';
import { agentPhoto } from '../../lib/agents/photo';
import { botOf } from '../../lib/bot/descriptor';
import { AgentNameInput } from './AgentNameInput';

export type IdentityDraft = { name: string; avatar: string | null };

export function OnboardingIdentity({
  draft,
  change,
  busy,
  error,
  create,
  cancel,
}: {
  draft: IdentityDraft;
  change: (draft: IdentityDraft) => void;
  busy: boolean;
  error: string;
  create: () => void;
  cancel?: () => void;
}) {
  const [studio, setStudio] = useState(false);
  const bot = botOf({ ...draft, name: draft.name || 'Your agent' });
  const photo = agentPhoto(draft.avatar);

  return (
    <form
      className="mx-auto grid w-full max-w-3xl justify-items-center gap-6 pt-8 text-center"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.name.trim()) create();
      }}
    >
      <section aria-label="Agent preview" className="grid justify-items-center gap-4">
        <div className="size-32">
          {photo ? (
            <img src={photo} alt="" className="size-full rounded-full object-cover" />
          ) : (
            <BotAvatar bot={bot} live pettable />
          )}
        </div>
        <Action type="button" tone="quiet" disabled={busy} onClick={() => setStudio(true)}>
          <Palette size={15} aria-hidden="true" /> Customize avatar
        </Action>
      </section>
      <AgentNameInput
        name={draft.name}
        change={(name) => change({ ...draft, name })}
        disabled={busy}
      />
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex items-center gap-3 pt-4">
        {cancel && (
          <Action type="button" tone="quiet" disabled={busy} onClick={cancel}>
            Cancel
          </Action>
        )}
        <Action tone="primary" type="submit" busy={busy} disabled={!draft.name.trim()}>
          Create agent
        </Action>
      </div>
      <BotStudio
        open={studio}
        bot={bot}
        avatar={draft.avatar}
        onOpenChange={setStudio}
        onDone={(avatar) => {
          change({ ...draft, avatar });
          setStudio(false);
        }}
      />
    </form>
  );
}
