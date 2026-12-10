import type { GetAgentResponse } from '@jian/protocol';
import { type Ref, useMemo } from 'react';
import type { Mood } from '../../lib/bot/botLife';
import { botOf } from '../../lib/bot/descriptor';
import { BotAvatar } from './BotAvatar';

/** The agent's bot. Only a face: its name is said beside it. */
export function AgentFace({
  agent,
  pettable = false,
  mood = 'idle',
  live = pettable || mood !== 'idle',
  className = '',
  ref,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  pettable?: boolean;
  mood?: Mood;
  live?: boolean;
  className?: string;
  ref?: Ref<HTMLSpanElement>;
}) {
  const { avatar, name } = agent;
  const bot = useMemo(() => botOf({ avatar, name }), [avatar, name]);

  return (
    <span ref={ref} className={`block shrink-0 ${className}`.trim()}>
      <BotAvatar bot={bot} live={live} pettable={pettable} mood={mood} />
    </span>
  );
}
