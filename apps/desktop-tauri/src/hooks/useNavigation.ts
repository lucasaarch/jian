import { useCallback, useState } from 'react';

interface Trail<Place> {
  places: Place[];
  at: number;
}

/** Where the app is, and the way back and forward through where it has been. */
export function useNavigation<Place extends string>(first: Place) {
  const [{ places, at }, setTrail] = useState<Trail<Place>>({ places: [first], at: 0 });

  const go = useCallback((place: Place) => {
    setTrail((trail) =>
      trail.places[trail.at] === place
        ? trail
        : // Going somewhere new from the past leaves the rest of it behind.
          { places: [...trail.places.slice(0, trail.at + 1), place], at: trail.at + 1 },
    );
  }, []);
  const step = useCallback((by: 1 | -1) => {
    setTrail((trail) =>
      trail.places[trail.at + by] === undefined ? trail : { ...trail, at: trail.at + by },
    );
  }, []);
  const back = useCallback(() => step(-1), [step]);
  const forward = useCallback(() => step(1), [step]);

  return {
    place: places[at] ?? first,
    go,
    back,
    forward,
    canBack: at > 0,
    canForward: at < places.length - 1,
  };
}
export type Navigation = ReturnType<typeof useNavigation>;
