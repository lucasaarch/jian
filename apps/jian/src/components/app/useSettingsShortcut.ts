import { useEffect, useEffectEvent } from 'react';
import { settingsPlace } from '../../lib/places';
import { mac } from '../../lib/platform';

/** Opens general settings with the platform's standard keyboard shortcut. */
export function useSettingsShortcut(go: (place: string) => void) {
  const openSettings = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== ',' || !(mac ? event.metaKey : event.ctrlKey))
      return;
    event.preventDefault();
    go(settingsPlace());
  });

  useEffect(() => {
    const keys = (event: KeyboardEvent) => openSettings(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);
}
