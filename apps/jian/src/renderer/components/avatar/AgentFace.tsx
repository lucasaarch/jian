import type { GetAgentResponse } from '@jian/protocol';
import { type Ref, useMemo, useState } from 'react';
import { agentPhoto } from '../../lib/agents/photo';
import type { Mood } from '../../lib/bot/botLife';
import { botOf } from '../../lib/bot/descriptor';
import { BotAvatar } from './BotAvatar';

/** The name is already announced by the surrounding control. */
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
  const [failed, setFailed] = useState<string>();
  const photo = useMemo(() => agentPhoto(avatar), [avatar]);
  const bot = useMemo(() => botOf({ avatar, name }), [avatar, name]);

  return (
    <span ref={ref} className={`block shrink-0 ${className}`.trim()}>
      {photo && failed !== photo ? (
        <img
          src={photo}
          alt=""
          draggable={false}
          className="block size-full rounded-full object-cover"
          onError={() => setFailed(photo)}
        />
      ) : (
        <BotAvatar bot={bot} live={live} pettable={pettable} mood={mood} />
      )}
    </span>
  );
}
