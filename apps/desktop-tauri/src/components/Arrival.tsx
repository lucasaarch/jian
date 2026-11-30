import type { AgentSummary } from '@jian/protocol';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { AgentHero } from './AgentHero';
import { Ripple } from './Ripple';

/** How long the agent holds the stage before the shell opens around it, in milliseconds. */
const LINGER_MS = 4_400;
const STILL_LINGER_MS = 1_200;
/** When the face lets go and the wave leaves it, in seconds: just after it comes to rest. */
const RELEASE_S = 1.4;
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
  const face = useRef<HTMLDivElement>(null);
  const done = useEffectEvent(onDone);

  useEffect(() => {
    const timer = window.setTimeout(() => done(), still ? STILL_LINGER_MS : LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [still]);

  return (
    <div className="relative isolate grid min-h-full place-items-center overflow-hidden px-5 py-12">
      {still ? null : <Ripple source={face} delay={RELEASE_S} />}
      <div className="relative grid w-full justify-items-center gap-6 text-center">
        {/* Where the face comes to rest, measured apart from it: it is still travelling here. */}
        <div
          ref={face}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-1/2 size-32 -translate-x-1/2"
        />
        {still ? null : (
          <motion.span
            aria-hidden="true"
            className="pointer-events-none absolute top-16 left-1/2 -z-10 size-[34rem] rounded-full bg-[radial-gradient(circle,var(--glass-press),transparent_65%)]"
            style={{ x: '-50%', y: '-50%' }}
            initial={{ opacity: 0, scale: 0.4 }}
            animate={{ opacity: [0, 0.3, 1, 0.5], scale: [0.4, 0.5, 1, 1] }}
            transition={{ duration: 3.4, times: [0, 0.4, 0.55, 1], ease: 'easeOut' }}
          />
        )}
        <AgentHero
          agent={agent}
          place="arrival"
          release={RELEASE_S}
          faceClassName="size-32 text-5xl font-semibold"
        />
        <motion.p
          role="status"
          className="text-lg text-muted"
          initial={still ? false : { opacity: 0, filter: 'blur(8px)', y: 8 }}
          animate={{ opacity: 1, filter: 'blur(0px)', y: 0 }}
          transition={{ duration: 0.9, delay: RELEASE_S + 0.35, ease: settle }}
        >
          {existing ? 'Welcome back.' : 'This is the beginning.'}
        </motion.p>
      </div>
    </div>
  );
}
