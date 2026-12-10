import { ChevronLeft, ChevronRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import type { HistoryActions } from './HistoryButtons';
import { THRESHOLD, useHistoryGestures } from './useHistoryGestures';

const PULLED_DISTANCE = 112;

/** Trackpad and touch history gestures belong to the content column. */
export function HistoryGestures({
  children,
  ...navigation
}: HistoryActions & { children: ReactNode }) {
  const { content, pull, ...pointerEvents } = useHistoryGestures(navigation);
  const reduceMotion = useReducedMotion();
  const goingBack = pull.direction === 'back';
  const allowed = goingBack ? navigation.canBack : navigation.canForward;
  const progress = allowed ? Math.min(pull.distance / THRESHOLD, 1) : 0;
  const pulled = Math.min(pull.distance * 0.8, PULLED_DISTANCE);
  const Icon = goingBack ? ChevronLeft : ChevronRight;

  return (
    <div
      ref={content}
      className="relative flex min-h-0 min-w-0 flex-1 touch-pan-y flex-col overscroll-x-contain"
      {...pointerEvents}
    >
      {children}
      <motion.div
        aria-hidden="true"
        className={`pointer-events-none absolute top-1/2 z-40 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-glass-edge bg-surface/95 text-ink shadow-glass ${goingBack ? 'left-0' : 'right-0'}`}
        initial={false}
        animate={{
          opacity: progress === 0 ? 0 : 0.25 + progress * 0.75,
          scale: progress === 0 ? 0.45 : 0.45 + progress * 0.55,
          x: goingBack ? -48 + pulled : 48 - pulled,
        }}
        transition={
          reduceMotion
            ? { duration: 0 }
            : { type: 'spring', stiffness: 420, damping: 34, mass: 0.65 }
        }
      >
        <Icon size={19} />
      </motion.div>
    </div>
  );
}
