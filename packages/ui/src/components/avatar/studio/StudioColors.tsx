import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { irises, skins } from '../../../lib/bot/colors';
import { type Bot, hasIris, optionsOf } from '../../../lib/bot/descriptor';

const bodyColors = optionsOf('color').filter(
  ([color]) => color !== 'mint' && color !== 'lime' && color !== 'coral',
);

export function StudioColors({ bot, onChange }: { bot: Bot; onChange: (bot: Bot) => void }) {
  const still = useReducedMotion() ?? false;

  return (
    <div className="absolute inset-x-2 top-3 z-10 flex flex-wrap justify-center gap-2 max-sm:top-2 max-sm:justify-between">
      <AnimatePresence initial={false}>
        {(['color', 'iris'] as const)
          .filter((slot) => slot === 'color' || hasIris(bot.eyes))
          .map((slot) => (
            <motion.fieldset
              key={slot}
              initial={{ opacity: 0, scale: still ? 1 : 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: still ? 1 : 0.95 }}
              transition={{ duration: 0.2 }}
              className="glass-strong grid grid-cols-5 gap-1.5 rounded-xl border border-glass-edge p-2 max-sm:grid-cols-3 max-sm:gap-1"
            >
              <legend className="sr-only">{slot === 'color' ? 'Bot color' : 'Eye color'}</legend>
              {slot === 'color'
                ? bodyColors.map(([color, name]) => (
                    <Swatch
                      key={color}
                      label={`${name} body`}
                      color={skins[color]}
                      selected={bot.color === color}
                      select={() => onChange({ ...bot, color })}
                    />
                  ))
                : optionsOf(slot).map(([iris, name]) => (
                    <Swatch
                      key={iris}
                      label={`${name} eyes`}
                      color={irises[iris]}
                      selected={bot.iris === iris}
                      select={() => onChange({ ...bot, iris })}
                    />
                  ))}
            </motion.fieldset>
          ))}
      </AnimatePresence>
    </div>
  );
}

function Swatch({
  label,
  color,
  selected,
  select,
}: {
  label: string;
  color: string;
  selected: boolean;
  select: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      title={label}
      onClick={select}
      style={{ backgroundColor: color }}
      className="size-5 rounded-full border border-muted/40 outline-offset-2 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-accent aria-pressed:outline-2 aria-pressed:outline-ink max-sm:size-4"
    />
  );
}
