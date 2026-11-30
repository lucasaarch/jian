import type { AgentSummary } from '@jian/protocol';
import { botOf } from '../lib/botAvatar';
import { BotAvatar } from './bot/BotAvatar';
import type { Mood } from './bot/botLife';

/** The agent's bot. Only a face: its name is said beside it. */
export function AgentFace({
  agent,
  pettable = false,
  mood,
  className = '',
}: {
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  pettable?: boolean;
  mood?: Mood;
  className?: string;
}) {
  return (
    <span className={`block shrink-0 ${className}`.trim()}>
      <BotAvatar bot={botOf(agent)} live pettable={pettable} mood={mood} />
    </span>
  );
}
