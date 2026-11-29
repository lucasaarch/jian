import type { AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useEffectEvent } from 'react';
import { AgentHero } from './AgentHero';

/** How long the agent holds the stage before the shell opens around it, in milliseconds. */
const LINGER_MS = 3_200;
const STILL_LINGER_MS = 1_200;
const settle = [0.23, 1, 0.32, 1] as const;

export function Arrival({
  agent,
  existing,
  onDone,
}: {
  agent: AgentSummary;
  existing: boolean;
  onDone: () => void;
}) {
  const still = useReducedMotion() ?? false;
  const done = useEffectEvent(onDone);

  useEffect(() => {
    const timer = window.setTimeout(() => done(), still ? STILL_LINGER_MS : LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [still]);

  return (
    <div className="grid min-h-full place-items-center overflow-hidden px-5 py-12">
      <div className="relative isolate grid w-full justify-items-center gap-6 text-center">
        {still ? null : (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-16 left-1/2 -z-10 size-0 *:absolute *:top-0 *:left-0"
          >
            <motion.span
              className="size-[34rem] rounded-full bg-[radial-gradient(circle,var(--glass-press),transparent_65%)]"
              style={{ x: '-50%', y: '-50%' }}
              initial={{ opacity: 0, scale: 0.4 }}
              animate={{ opacity: [0, 1, 0.65], scale: 1 }}
              transition={{ duration: 2.2, delay: 0.35, ease: settle }}
            />
            {[0.75, 1.1, 1.45].map((delay) => (
              <motion.span
                key={delay}
                className="size-32 rounded-full border border-ink"
                style={{ x: '-50%', y: '-50%' }}
                initial={{ opacity: 0, scale: 1 }}
                animate={{ opacity: [0, 0.35, 0], scale: 3.4 }}
                transition={{ duration: 1.8, delay, ease: 'easeOut', times: [0, 0.12, 1] }}
              />
            ))}
          </span>
        )}
        <AgentHero agent={agent} place="arrival" faceClassName="size-32 text-5xl font-semibold" />
        <motion.p
          role="status"
          className="text-lg text-muted"
          initial={still ? false : { opacity: 0, filter: 'blur(8px)', y: 8 }}
          animate={{ opacity: 1, filter: 'blur(0px)', y: 0 }}
          transition={{ duration: 0.9, delay: 1, ease: settle }}
        >
          {existing ? 'Welcome back.' : 'This is the beginning.'}
        </motion.p>
      </div>
    </div>
  );
}
