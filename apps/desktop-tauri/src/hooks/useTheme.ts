import { useEffect, useSyncExternalStore } from 'react';
import { useThemeStore } from '../stores/themeStore';

export type Theme = 'light' | 'dark';

const system = window.matchMedia('(prefers-color-scheme: dark)');
const follow = (changed: () => void) => {
  system.addEventListener('change', changed);
  return () => system.removeEventListener('change', changed);
};

/** The theme the app is in, kept on the page: the one chosen, or the system's as it is now. */
export function useTheme(): { theme: Theme } {
  const choice = useThemeStore((store) => store.choice);
  const dark = useSyncExternalStore(follow, () => system.matches);
  const theme: Theme = choice === 'system' ? (dark ? 'dark' : 'light') : choice;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return { theme };
}

const root = document.documentElement;
const watch = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(root, { attributeFilter: ['class'] });
  return () => observer.disconnect();
};

/** The theme the page is in, for what is drawn apart from its styles. */
export const useShownTheme = (): Theme =>
  useSyncExternalStore(watch, () => (root.classList.contains('dark') ? 'dark' : 'light'));
