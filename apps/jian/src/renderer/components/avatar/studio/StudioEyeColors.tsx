import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { irises } from '../../../lib/bot/colors';
import { type Bot, hasIris, optionsOf } from '../../../lib/bot/descriptor';

/** Over the bot itself, for the eyes that have a colour of their own. */
export function StudioEyeColors({ bot, onChange }: { bot: Bot; onChange: (bot: Bot) => void }) {
  const still = useReducedMotion() ?? false;

  return (
    <AnimatePresence initial={false}>
      {hasIris(bot.eyes) ? (
        <motion.fieldset
          initial={{ opacity: 0, scale: still ? 1 : 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: still ? 1 : 0.9 }}
          transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
          // Beside the bot where there is no room above it.
          className="absolute top-4 grid grid-cols-5 gap-2 rounded-panel border border-glass-edge bg-floating/95 p-2.5 shadow-glass backdrop-blur-xl max-sm:top-auto max-sm:left-3 max-sm:grid-cols-2"
        >
          <legend className="sr-only">Eye color</legend>
          {optionsOf('iris').map(([iris, name]) => (
            <button
              key={iris}
              type="button"
              aria-label={`${name} eyes`}
              aria-pressed={bot.iris === iris}
              title={name}
              onClick={() => onChange({ ...bot, iris })}
              style={{ backgroundColor: irises[iris] }}
              className="size-5 rounded-full border border-muted/40 outline-offset-2 transition-transform hover:scale-115 focus-visible:outline-2 focus-visible:outline-accent aria-pressed:outline-2 aria-pressed:outline-ink"
            />
          ))}
        </motion.fieldset>
      ) : null}
    </AnimatePresence>
  );
}
