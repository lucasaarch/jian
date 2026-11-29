let theme = null;

try {
  const savedTheme = window.localStorage.getItem('jian-theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    theme = savedTheme;
  }
} catch {
  // Fall back to the system preference when browser storage is unavailable.
}

theme ??= window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
document.documentElement.classList.toggle('dark', theme === 'dark');
document.documentElement.dataset.theme = theme;
