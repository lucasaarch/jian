import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface ShellStore {
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  inspectorTab: 'now' | 'about';
  /** The person's own widths in pixels; null is the default. Only their resize writes them. */
  sidebarWidth: number | null;
  inspectorWidth: number | null;
  set: (layout: Partial<Omit<ShellStore, 'set'>>) => void;
}

export const useShellStore = create<ShellStore>()(
  persist(
    (set) => ({
      sidebarOpen: true,
      inspectorOpen: false,
      inspectorTab: 'now',
      sidebarWidth: null,
      inspectorWidth: null,
      set: (layout) => set(layout),
    }),
    { name: 'jian-shell' },
  ),
);
