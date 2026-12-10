import { useCallback, useState } from 'react';
import { type WorkspacePlace, workspacePlaceKey } from '../../lib/workspace/places';

const MAX_HISTORY = 100;

interface Trail {
  places: WorkspacePlace[];
  at: number;
}

export function useWorkspaceNavigation() {
  const [trail, setTrail] = useState<Trail>({ places: [{ kind: 'agents' }], at: 0 });
  const go = useCallback((place: WorkspacePlace, from?: WorkspacePlace) => {
    setTrail((current) => {
      const shown = current.places[current.at];
      // A save or stream can finish after its page has already started to exit.
      if (from && shown !== from) return current;
      if (shown && workspacePlaceKey(shown) === workspacePlaceKey(place)) return current;
      const places = [...current.places.slice(0, current.at + 1), place].slice(-MAX_HISTORY);
      return { places, at: places.length - 1 };
    });
  }, []);

  const step = useCallback((by: number) => {
    setTrail((current) => {
      const at = current.at + by;
      return current.places[at] ? { ...current, at } : current;
    });
  }, []);

  const back = useCallback(() => step(-1), [step]);
  const forward = useCallback(() => step(1), [step]);

  return {
    place: trail.places[trail.at] ?? { kind: 'agents' as const },
    go,
    back,
    forward,
    canBack: trail.at > 0,
    canForward: trail.at < trail.places.length - 1,
  };
}

export type WorkspaceNavigation = ReturnType<typeof useWorkspaceNavigation>;
