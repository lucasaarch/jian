import { useLayoutEffect, useRef, useState } from 'react';
import {
  cancelPaneAnimations,
  prefersReducedMotion,
  swapPanes,
} from '../../../lib/animation/panes';
import { type StudioTab, studioTabs } from './studioTabs';

interface View {
  tab: StudioTab;
  /** The tab on its way out, until it is gone. */
  previous: StudioTab | null;
  direction: number;
  id: number;
}

/** Keep the old options mounted until their pane has finished sliding out. */
export function useStudioTabs() {
  const [view, setView] = useState<View>({ tab: 'shape', previous: null, direction: 1, id: 0 });
  const [scrolled, setScrolled] = useState(false);
  const entering = useRef<HTMLFieldSetElement>(null);
  const leaving = useRef<HTMLFieldSetElement>(null);

  // The same change of panes as between the agent creation steps.
  useLayoutEffect(() => {
    if (view.id === 0) return;
    cancelPaneAnimations(entering.current, leaving.current);
    return swapPanes({
      entering: entering.current,
      leaving: leaving.current,
      direction: view.direction,
      slide: !prefersReducedMotion(),
      finish: () =>
        setView((state) => (state.id === view.id ? { ...state, previous: null } : state)),
    });
  }, [view.id, view.direction]);

  const turnTo = (tab: StudioTab) => {
    if (tab === view.tab) return;
    const at = (value: StudioTab) => studioTabs.findIndex((item) => item.value === value);
    setView({
      tab,
      previous: view.tab,
      direction: at(tab) > at(view.tab) ? 1 : -1,
      id: view.id + 1,
    });
    setScrolled(false);
  };

  return { view, scrolled, setScrolled, entering, leaving, turnTo };
}
