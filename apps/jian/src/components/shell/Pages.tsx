import { LayoutGroup } from 'motion/react';
import { type ReactNode, useState } from 'react';

/** The current page identity in this column. */
export interface Place {
  /** Changing the view remounts its page content. */
  view: string;
}

/**
 * Each place has its own layout group so shared layout animations never cross page boundaries.
 */
export function Pages({ place, children }: { place: Place; children: ReactNode }) {
  const [first] = useState(place.view);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <LayoutGroup id={place.view === first ? undefined : place.view}>
        <div key={place.view} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {children}
        </div>
      </LayoutGroup>
    </div>
  );
}
