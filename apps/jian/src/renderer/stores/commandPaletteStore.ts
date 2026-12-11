import { create } from 'zustand';
import { persist } from 'zustand/middleware';

const historyLimit = 30;

export const useCommandPaletteStore = create<{
  favorites: string[];
  recent: string[];
  toggleFavorite: (id: string) => void;
  remember: (id: string) => void;
}>()(
  persist(
    (set) => ({
      favorites: [],
      recent: [],
      toggleFavorite: (id) =>
        set(({ favorites }) => ({
          favorites: favorites.includes(id)
            ? favorites.filter((favorite) => favorite !== id)
            : [...favorites, id],
        })),
      remember: (id) =>
        set(({ recent }) => ({
          recent: [id, ...recent.filter((entry) => entry !== id)].slice(0, historyLimit),
        })),
    }),
    {
      name: 'jian-command-palette',
      partialize: ({ favorites, recent }) => ({ favorites, recent }),
    },
  ),
);
