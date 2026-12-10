import type { GetAgentResponse } from '@jian/protocol';
import { useMemo } from 'react';
import { botOf } from '../lib/botAvatar';
import { BotAvatar } from './bot/BotAvatar';
import type { Mood } from './bot/botLife';

/** The agent's bot. Only a face: its name is said beside it. */
export function AgentFace({
  agent,
  pettable = false,
  mood = 'idle',
  className = '',
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  pettable?: boolean;
  mood?: Mood;
  className?: string;
}) {
  const { avatar, name } = agent;
  const bot = useMemo(() => botOf({ avatar, name }), [avatar, name]);

  return (
    <span className={`block shrink-0 ${className}`.trim()}>
      <BotAvatar bot={bot} live={pettable || mood !== 'idle'} pettable={pettable} mood={mood} />
    </span>
  );
}
