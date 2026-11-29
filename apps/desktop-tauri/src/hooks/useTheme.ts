import { useLayoutEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

function readTheme(): Theme {
  const appliedTheme = document.documentElement.dataset.theme;
  if (appliedTheme === 'light' || appliedTheme === 'dark') return appliedTheme;

  try {
    const savedTheme = window.localStorage.getItem('jian-theme');
    if (savedTheme === 'light' || savedTheme === 'dark') return savedTheme;
  } catch {
    // The system preference remains available when storage is disabled.
  }

  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('jian-theme', theme);
    } catch {
      // The selected theme still applies for this session when storage is disabled.
    }
  }, [theme]);

  return { theme, setTheme };
}
