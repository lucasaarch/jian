import { Crown, Eye, Glasses, type LucideIcon, Shapes } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { type Bot, type BotSlot, hasIris } from '../../lib/botAvatar';
import { irises, skins } from './colors';

/** An eye's colour is chosen with the eyes, and is no tab of its own. */
export type StudioTab = Exclude<BotSlot, 'iris'>;

export const studioTabs: { value: StudioTab; label: string; icon?: LucideIcon }[] = [
  { value: 'shape', label: 'Shape', icon: Shapes },
  // Its icon is the colour itself.
  { value: 'color', label: 'Color' },
  { value: 'eyes', label: 'Eyes', icon: Eye },
  { value: 'hat', label: 'Hat', icon: Crown },
  { value: 'glasses', label: 'Glasses', icon: Glasses },
];

const glide = { type: 'spring', stiffness: 420, damping: 34 } as const;

/**
 * The studio's tabs, afloat over what it offers. The one chosen opens to its name; the others are
 * icons, which take their colours from the bot as it is. It draws in as the page scrolls under it.
 */
export function StudioIsland({
  bot,
  value,
  scrolled,
  onChange,
}: {
  bot: Bot;
  value: StudioTab;
  scrolled: boolean;
  onChange: (tab: StudioTab) => void;
}) {
  const still = useReducedMotion() ?? false;
  const transition = still ? { duration: 0 } : glide;

  return (
    <motion.nav
      aria-label="Part"
      initial={false}
      animate={{ scale: scrolled ? 0.92 : 1, y: scrolled ? -4 : 0 }}
      transition={transition}
      className="pointer-events-auto flex origin-top gap-0.5 rounded-full border border-glass-edge bg-surface/85 p-1 shadow-glass backdrop-blur-xl backdrop-saturate-150"
    >
      {studioTabs.map(({ value: tab, label, icon: Icon }) => {
        const chosen = tab === value;
        return (
          <button
            key={tab}
            type="button"
            aria-label={label}
            aria-pressed={chosen}
            title={label}
            onClick={() => onChange(tab)}
            className="relative flex h-9 items-center rounded-full px-2.5 text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-pressed:text-ink"
          >
            {chosen ? (
              <motion.span
                layoutId="studio-tab"
                transition={transition}
                className="absolute inset-0 rounded-full bg-glass-press"
              />
            ) : null}
            <span className="relative grid size-4.5 place-items-center">
              {Icon ? (
                <Icon
                  size={17}
                  strokeWidth={1.8}
                  aria-hidden="true"
                  color={
                    tab === 'eyes' && hasIris(bot.eyes) && bot.iris !== 'black'
                      ? irises[bot.iris]
                      : undefined
                  }
                />
              ) : (
                <span
                  className="size-4 rounded-full border border-muted/40 transition-colors"
                  style={{ backgroundColor: skins[bot.color] }}
                />
              )}
            </span>
            <motion.span
              aria-hidden="true"
              initial={false}
              animate={{ width: chosen ? 'auto' : 0, opacity: chosen ? 1 : 0 }}
              transition={transition}
              className="relative overflow-hidden text-[13px] whitespace-nowrap"
            >
              <span className="block pr-1 pl-2">{label}</span>
            </motion.span>
          </button>
        );
      })}
    </motion.nav>
  );
}
