import type { Mood } from '../../lib/bot/botLife';
import type { Bot } from '../../lib/bot/descriptor';
import { useBotAvatar } from './useBotAvatar';

/**
 * A bot, drawn in the square it is given. Still unless `live`: a page of options is a page of
 * pictures.
 */
export function BotAvatar({
  bot,
  live = false,
  tilted = false,
  mood = 'idle',
}: {
  bot: Bot;
  mood?: Mood;
  live?: boolean;
  tilted?: boolean;
}) {
  const { canvas, failed } = useBotAvatar({ bot, live, mood, tilted });
  return (
    <span aria-hidden="true" className="pointer-events-none relative block size-full select-none">
      <canvas
        ref={canvas}
        className="absolute top-1/2 left-1/2 size-[180%] max-w-none -translate-1/2"
      />
      {failed ? <span className="absolute inset-[8%] rounded-full bg-glass-press" /> : null}
    </span>
  );
}
