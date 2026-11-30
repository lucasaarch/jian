import type { AgentSummary } from '@jian/protocol';
import { decodeBot } from '../lib/botAvatar';
import { BotAvatar } from './bot/BotAvatar';
import type { Mood } from './bot/botLife';

/** The agent's bot, its picture, or the first letter of its name. */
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
  const bot = decodeBot(agent.avatar);

  if (bot) {
    return (
      <span className={`block shrink-0 ${className}`.trim()}>
        <BotAvatar bot={bot} live pettable={pettable} mood={mood} />
      </span>
    );
  }

  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden rounded-full border border-glass-edge bg-glass-press text-ink ${className}`.trim()}
    >
      {agent.avatar ? (
        <img src={agent.avatar} alt="" className="size-full object-cover" />
      ) : (
        agent.name.trim().charAt(0).toUpperCase()
      )}
    </span>
  );
}
