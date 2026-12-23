'use client';

import { Palette } from 'lucide-react';
import { useState } from 'react';
import { BotStudio } from '../components/avatar/studio/BotStudio';
import { Action, AgentFace } from '../kit';
import { botOf } from '../lib/bot/descriptor';

export function AgentAvatar({
  name,
  avatar,
  onChange,
}: {
  name: string;
  avatar: string | null;
  onChange: (avatar: string) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex items-center gap-3.5">
      <AgentFace name={name} avatar={avatar} size={3} interactive />
      <Action tone="outline" size="field" onClick={() => setOpen(true)}>
        <Palette size={15} aria-hidden="true" /> Customize
      </Action>
      <BotStudio
        open={open}
        bot={botOf({ name, avatar })}
        avatar={avatar}
        onOpenChange={setOpen}
        onDone={(next) => {
          onChange(next);
          setOpen(false);
        }}
      />
    </div>
  );
}
