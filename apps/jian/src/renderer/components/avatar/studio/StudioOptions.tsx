import type { Ref } from 'react';
import { type Bot, optionsOf } from '../../../lib/bot/descriptor';
import { BotAvatar } from '../BotAvatar';
import { type StudioTab, studioTabs } from './studioTabs';

/** One tab's options. Each scrolls by itself, so the one leaving goes as it was. */
export function StudioOptions({
  ref,
  tab,
  bot,
  leaving = false,
  onChange,
  onScrolled,
}: {
  ref: Ref<HTMLFieldSetElement>;
  tab: StudioTab;
  bot: Bot;
  leaving?: boolean;
  onChange: (bot: Bot) => void;
  onScrolled?: (scrolled: boolean) => void;
}) {
  return (
    <fieldset
      ref={ref}
      data-pane
      inert={leaving}
      aria-hidden={leaving || undefined}
      onScroll={(event) => onScrolled?.(event.currentTarget.scrollTop > 12)}
      className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain border-0 px-5 pt-18 pb-24 scroll-pt-20 scroll-pb-24"
    >
      <legend className="sr-only">{studioTabs.find(({ value }) => value === tab)?.label}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
        {optionsOf(tab).map(([id, name]) => {
          const option = { ...bot, [tab]: id } as Bot;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={bot[tab] === id}
              onClick={() => onChange(option)}
              className="grid justify-items-center gap-2 rounded-panel border border-transparent px-2 pt-8 pb-3 text-xs text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-pressed:border-glass-edge aria-pressed:bg-glass-press aria-pressed:text-ink"
            >
              <span className="size-18">
                <BotAvatar bot={option} />
              </span>
              {name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
