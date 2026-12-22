import type { Mood } from '../../lib/bot/botLife';
import { type Bot, lovesBananas } from '../../lib/bot/descriptor';
import { useBotAvatar } from './useBotAvatar';

const FLOATS = [0, 1, 2, 3, 4, 5];
const HEART =
  'M0 10C-4 6-12 1-12-5C-12-9-9-11-6.5-11C-3.5-11-1.2-9.2 0-6.6C1.2-9.2 3.5-11 6.5-11C9-11 12-9 12-5C12 1 4 6 0 10Z';

function Banana() {
  return (
    <>
      <path
        d="M-10.5-11C-12.500 1-4 12.500 11 11.500C13.500 11.300 14 8.800 12 8C4 5.500-3.500-1-6.800-11.500C-7.500-13.500-10.200-13-10.500-11Z"
        fill="#ffd93b"
        stroke="#8a5a12"
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
      <path
        d="M-9-7C-8.500 2.500-2 9 8.500 10"
        fill="none"
        stroke="#e8b01e"
        strokeWidth={1.6}
        strokeLinecap="round"
      />
      <path d="M-10.600-10.500L-9.800-15.500L-7-15L-6.700-11.500Z" fill="#8a5a12" />
      <circle cx={12.2} cy={9.8} r={1.9} fill="#6b430c" />
    </>
  );
}

/**
 * A bot, drawn in the square it is given; a hat rises above it. Still unless `live`: a page of
 * options is a page of pictures.
 */
export function BotAvatar({
  bot,
  live = false,
  pettable = false,
  mood = 'idle',
}: {
  bot: Bot;
  mood?: Mood;
  live?: boolean;
  /** Answers strokes and pokes. Not inside a button, whose press is not a poke. */
  pettable?: boolean;
}) {
  const { canvas, hearts, touch, failed } = useBotAvatar({ bot, live, mood });
  const bananas = lovesBananas(bot);

  return (
    <span aria-hidden="true" className="relative block size-full select-none">
      <canvas
        ref={canvas}
        className="pointer-events-none absolute top-1/2 left-1/2 size-[180%] max-w-none -translate-1/2"
      />
      {failed ? <span className="absolute inset-[8%] rounded-full bg-glass-press" /> : null}
      {pettable ? (
        <>
          <div
            ref={touch}
            className="absolute inset-[7%] top-[11%] cursor-grab touch-none rounded-full active:cursor-grabbing"
          />
          <svg
            ref={hearts}
            viewBox="-50 -50 100 100"
            className="pointer-events-none absolute inset-0 size-full overflow-visible"
          >
            <title>Affection</title>
            {FLOATS.map((float) => (
              <g key={float} data-float opacity={0}>
                {bananas ? <Banana /> : <path d={HEART} fill="#ff5f8f" />}
              </g>
            ))}
          </svg>
        </>
      ) : null}
    </span>
  );
}
