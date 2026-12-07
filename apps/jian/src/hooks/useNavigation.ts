import { useCallback, useRef, useState } from 'react';

let nextEntryKey = 1;

interface Trail<Place> {
  places: Place[];
  keys: number[];
  at: number;
}

/** Where the app is, and the way back and forward through where it has been. */
export function useNavigation<Place extends string>(first: Place) {
  const [trail, setTrail] = useState<Trail<Place>>(() => ({
    places: [first],
    keys: [nextEntryKey++],
    at: 0,
  }));
  const recoveredKeys = useRef<number[]>([]);
  const keysFor = useCallback(
    (current: Trail<Place>) =>
      current.places.map((_, index) => {
        const key = current.keys?.[index];
        if (key !== undefined) return key;
        recoveredKeys.current[index] ??= nextEntryKey++;
        return recoveredKeys.current[index];
      }),
    [],
  );
  const { places, at } = trail;
  const keys = keysFor(trail);

  const go = useCallback(
    (place: Place) => {
      const key = nextEntryKey++;
      setTrail((trail) =>
        trail.places[trail.at] === place
          ? { ...trail, keys: keysFor(trail) }
          : // Going somewhere new from the past leaves the rest of it behind.
            {
              places: [...trail.places.slice(0, trail.at + 1), place],
              keys: [...keysFor(trail).slice(0, trail.at + 1), key],
              at: trail.at + 1,
            },
      );
    },
    [keysFor],
  );
  const step = useCallback(
    (by: 1 | -1) => {
      setTrail((trail) => {
        const keys = keysFor(trail);
        const at = trail.at + by;
        return trail.places[at] === undefined ? { ...trail, keys } : { ...trail, keys, at };
      });
    },
    [keysFor],
  );
  const back = useCallback(() => step(-1), [step]);
  const forward = useCallback(() => step(1), [step]);

  return {
    place: places[at] ?? first,
    entryKey: keys[at] ?? keys.at(-1) ?? 0,
    go,
    back,
    forward,
    canBack: at > 0,
    canForward: at < places.length - 1,
  };
}
export type Navigation = ReturnType<typeof useNavigation>;
