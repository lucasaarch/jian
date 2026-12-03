import { create } from 'zustand';

export type ThemeChoice = 'system' | 'light' | 'dark';

/** Also read by `theme-init.js`, before the app is there, so the window does not flash. */
const KEY = 'jian-theme';

function saved(): ThemeChoice {
  try {
    const choice = window.localStorage.getItem(KEY);
    return choice === 'light' || choice === 'dark' ? choice : 'system';
  } catch {
    // With no storage the system's is followed.
    return 'system';
  }
}

export const useThemeStore = create<{
  choice: ThemeChoice;
  choose: (choice: ThemeChoice) => void;
}>()((set) => ({
  choice: saved(),
  choose: (choice) => {
    try {
      if (choice === 'system') window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, choice);
    } catch {
      // It still holds for as long as the app is open.
    }
    set({ choice });
  },
}));
