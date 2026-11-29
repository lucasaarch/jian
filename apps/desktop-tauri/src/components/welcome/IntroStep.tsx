import { motion, useReducedMotion } from 'motion/react';
import mark from '../../assets/jian.svg';

const INTRO_EASE = [0.16, 1, 0.3, 1] as const;

export function IntroStep() {
  const reducedMotion = useReducedMotion() ?? false;
  const reveal = (delay: number) => ({
    initial: reducedMotion ? false : { opacity: 0, filter: 'blur(8px)', y: 10 },
    animate: {
      opacity: 1,
      filter: 'blur(0px)',
      y: 0,
      transitionEnd: { filter: 'none' },
    },
    transition: {
      duration: reducedMotion ? 0 : 1,
      delay: reducedMotion ? 0 : delay,
      ease: INTRO_EASE,
    },
  });

  return (
    <div className="relative isolate mx-auto grid w-full max-w-3xl justify-items-center gap-6 py-6 text-center sm:gap-8 sm:py-10">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 -z-10 h-48 w-[min(100%,36rem)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent/[0.04] blur-[80px] dark:bg-accent/[0.1]"
      />
      <motion.div {...reveal(0.08)}>
        <img src={mark} alt="Jian" className="size-12 dark:invert" />
      </motion.div>
      <motion.h1
        {...reveal(0.22)}
        className="max-w-[20ch] text-[clamp(2.5rem,5vw,4.5rem)] leading-[1.04] font-medium tracking-[-0.045em] text-balance"
        style={{
          textShadow: '0 0 32px color-mix(in srgb, var(--accent) 15%, transparent)',
        }}
      >
        <span className="block">A little intelligence.</span>
        <span className="block text-muted">A world of possibility.</span>
      </motion.h1>
    </div>
  );
}
