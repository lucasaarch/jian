export type Theme = 'light' | 'dark';

/** Set the same theme on the app document and on the Storybook preview. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
}
