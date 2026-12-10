import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface ShellStore {
  sidebarOpen: boolean;
  inspectorOpen: boolean;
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
      sidebarWidth: null,
      inspectorWidth: null,
      set: (layout) => set(layout),
    }),
    {
      name: 'jian-shell',
      partialize: ({ sidebarOpen, sidebarWidth, inspectorWidth }) => ({
        sidebarOpen,
        sidebarWidth,
        inspectorWidth,
      }),
    },
  ),
);
