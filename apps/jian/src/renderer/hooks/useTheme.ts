import { useEffect, useSyncExternalStore } from 'react';
import { applyTheme, type Theme } from '../lib/theme';
import { useThemeStore } from '../stores/themeStore';

const system = window.matchMedia('(prefers-color-scheme: dark)');

function followSystem(changed: () => void) {
  system.addEventListener('change', changed);
  return () => system.removeEventListener('change', changed);
}

/** Keep the page in the chosen theme, or follow the operating system when set to system. */
export function useTheme(): { theme: Theme } {
  const choice = useThemeStore((store) => store.choice);
  const systemIsDark = useSyncExternalStore(followSystem, () => system.matches);
  const theme = choice === 'system' ? (systemIsDark ? 'dark' : 'light') : choice;

  useEffect(() => applyTheme(theme), [theme]);
  return { theme };
}
