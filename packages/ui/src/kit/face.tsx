'use client';

import { BotAvatar } from '../components/avatar/BotAvatar';
import type { Mood } from '../lib/bot/botLife';
import { decodeBot } from '../lib/bot/descriptor';

/** An agent's face in the kit: its picture, or its initial on glass. `size` in rem. */
export function AgentFace({
  name,
  avatar,
  size = 1.5,
  live = false,
  mood,
}: {
  name: string;
  avatar?: string | null;
  size?: number;
  live?: boolean;
  mood?: Mood;
}) {
  const bot = decodeBot(avatar);
  return (
    <span
      aria-hidden="true"
      style={{ width: `${size}rem`, height: `${size}rem`, fontSize: `${size * 0.45}rem` }}
      className={
        bot
          ? 'grid shrink-0 place-items-center'
          : 'grid shrink-0 place-items-center overflow-hidden rounded-full border border-glass-edge bg-glass-press font-semibold text-ink [&_img]:size-full [&_img]:object-cover'
      }
    >
      {bot ? (
        <BotAvatar bot={bot} live={live} mood={mood} />
      ) : avatar ? (
        <img src={avatar} alt="" />
      ) : (
        name.slice(0, 1).toLocaleUpperCase()
      )}
    </span>
  );
}
