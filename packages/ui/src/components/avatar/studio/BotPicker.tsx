import { useId } from 'react';
import { surfaceCard } from '../../../kit';
import { skins } from '../../../lib/bot/colors';
import { type Bot, optionsOf } from '../../../lib/bot/descriptor';
import { BotAvatar } from '../BotAvatar';

// Saved Kitty avatars still render, but new selections use the current set.
const shapes = optionsOf('shape').filter(([shape]) => shape !== 'cat');
const colorOrder = [
  'pearl',
  'brown',
  'red',
  'coral',
  'tangerine',
  'green',
  'mint',
  'sky',
  'violet',
  'rose',
  'graphite',
] as const;
const colorLabels = Object.fromEntries(optionsOf('color'));

/** The only choices Jian offers for a bot: its silhouette and body color. */
export function BotPicker({ bot, onChange }: { bot: Bot; onChange: (bot: Bot) => void }) {
  const outline = useId();
  return (
    <div className={`${surfaceCard} @container relative grid w-full min-w-0 gap-3 p-4`}>
      <svg aria-hidden="true" className="absolute size-0">
        <defs>
          <filter id={outline}>
            <feGaussianBlur in="SourceAlpha" stdDeviation="2.1" result="blur" />
            <feComponentTransfer in="blur" result="outer">
              <feFuncA type="linear" slope="22" intercept="-1" />
            </feComponentTransfer>
            <feComponentTransfer in="blur" result="inner">
              <feFuncA type="linear" slope="10" intercept="-2" />
            </feComponentTransfer>
            <feComposite in="outer" in2="inner" operator="out" result="ring" />
            <feFlood floodColor="var(--muted)" floodOpacity="0.72" />
            <feComposite in2="ring" operator="in" />
            <feMerge>
              <feMergeNode />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
      </svg>
      <fieldset className="m-0 grid min-w-0 grid-cols-6 justify-items-center gap-y-2 border-0 p-0">
        <legend className="sr-only">Bot shape</legend>
        {shapes.map(([shape, label]) => {
          const option = { ...bot, shape };
          return (
            <button
              key={shape}
              type="button"
              aria-label={label}
              aria-pressed={bot.shape === shape}
              onClick={() => onChange(option)}
              className="grid aspect-square w-full max-w-13 min-w-0 place-items-center [overflow:clip] [overflow-clip-margin:5px] transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span
                className="size-[92%]"
                style={{ filter: bot.shape === shape ? `url(#${outline})` : undefined }}
              >
                <BotAvatar bot={option} tilted />
              </span>
            </button>
          );
        })}
      </fieldset>
      <div className="border-t border-glass-edge pt-4">
        <fieldset className="m-0 flex min-w-0 flex-wrap items-center justify-center gap-3 @[22rem]:justify-between @[22rem]:gap-2 border-0 p-0">
          <legend className="sr-only">Bot color</legend>
          {colorOrder.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`${colorLabels[color]} body`}
              aria-pressed={bot.color === color}
              title={`${colorLabels[color]} body`}
              onClick={() => onChange({ ...bot, color })}
              style={{ backgroundColor: skins[color] }}
              className="aspect-square w-[calc((100%-3.75rem)/6)] min-w-0 @[22rem]:max-w-9 @[22rem]:flex-1 rounded-full border border-muted/40 outline-offset-2 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-accent aria-pressed:outline-2 aria-pressed:outline-ink"
            />
          ))}
        </fieldset>
      </div>
    </div>
  );
}
