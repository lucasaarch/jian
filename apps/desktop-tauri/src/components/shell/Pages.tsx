import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useIsPresent,
  useReducedMotion,
  type Variants,
} from 'motion/react';
import { type ReactNode, useState } from 'react';

const settle = [0.23, 1, 0.32, 1] as const;

/** How one place stands to another: inside it, or somewhere before or after it. */
export interface Place {
  /** What it is. Another is another page. */
  view: string;
  depth: number;
  order: number;
}

interface Way {
  x: number;
  y: number;
}

/** From what side a place comes in, when another was there. */
export function wayOf(from: Place, to: Place): Way {
  if (to.depth !== from.depth) return { x: to.depth > from.depth ? 28 : -28, y: 0 };
  return { x: 0, y: to.order === from.order ? 0 : to.order > from.order ? 16 : -16 };
}

const variants: Variants = {
  enter: ({ x, y }: Way) => ({ opacity: 0, x, y }),
  there: { opacity: 1, x: 0, y: 0, transition: { duration: 0.36, ease: settle } },
  leave: ({ x, y }: Way) => ({
    opacity: 0,
    x: -x / 2,
    y: -y / 2,
    transition: { duration: 0.14, ease: 'easeOut' },
  }),
};

/**
 * What fills a column, going from one page to another: the one that leaves fades as the next comes
 * in from where it stands to it. All that is in a column goes through here, so nothing just appears.
 */
export function Pages({ place, children }: { place: Place; children: ReactNode }) {
  const still = useReducedMotion() ?? false;
  const [trail, setTrail] = useState({ now: place, way: { x: 0, y: 0 } });
  if (trail.now.view !== place.view) setTrail({ now: place, way: wayOf(trail.now, place) });
  const way = still ? { x: 0, y: 0 } : trail.way;
  const [first] = useState(place.view);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <AnimatePresence initial={false} custom={way} mode="popLayout">
        <motion.div
          key={place.view}
          custom={way}
          variants={variants}
          initial="enter"
          animate="there"
          exit="leave"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {/* What travels from one page to another does so within a page: an agent's face does not
              become another's. But what the app opened with is where the one before it led to. */}
          <LayoutGroup id={place.view === first ? undefined : place.view}>
            <Leaving>{children}</Leaving>
          </LayoutGroup>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** A page on its way out is looked at and no longer used. */
function Leaving({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <div inert={!present} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {children}
    </div>
  );
}
