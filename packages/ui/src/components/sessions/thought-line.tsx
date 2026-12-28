'use client';

import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { OrbState } from 'thinking-orbs';
import { AgentFace } from '../../kit/face';
import { ShinyText } from '../../kit/shiny-text';
import type { Profile } from '../../lib/api';
import type { Mood } from '../../lib/bot/botLife';

export function WorkMark({
  working,
  failed = false,
  orb = 'composing',
}: {
  working: boolean;
  failed?: boolean;
  orb?: OrbState;
}) {
  if (working)
    return (
      <span className="work-mark" data-working data-activity={orb} aria-hidden="true">
        <span className="work-spinner" />
      </span>
    );

  return (
    <span className="work-mark" data-failed={failed || undefined} aria-hidden="true">
      {failed ? <X size={14} strokeWidth={2.6} /> : <Check size={14} strokeWidth={2.6} />}
    </span>
  );
}

export function AgentActivity({
  agent,
  mood = 'thinking',
  label = 'Thinking',
  after,
  spoken,
}: {
  agent?: Pick<Profile, 'name' | 'avatar'>;
  mood?: Mood;
  label?: string;
  after?: ReactNode;
  spoken?: string;
}) {
  return (
    <div className="thought-line agent-activity" data-working data-mood={mood}>
      <AgentFace
        name={agent?.name ?? 'Agent'}
        avatar={agent?.avatar}
        live
        mood={mood}
        size={1.875}
      />
      <span key={label} className="thought-label min-w-0 truncate" title={label} aria-hidden="true">
        <ShinyText className="max-w-full truncate align-bottom">{label}</ShinyText>
      </span>
      {after}
      <span className="sr-only" role="status">
        {label}
        {spoken && <> · {spoken}</>}
      </span>
    </div>
  );
}
