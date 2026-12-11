import { create } from 'zustand';
import { defaultWallpaper, findWallpaperOption, type WallpaperId } from '../lib/wallpapers';

const key = 'jian-wallpaper';

function savedWallpaper() {
  try {
    return findWallpaperOption(window.localStorage.getItem(key)).id;
  } catch {
    return defaultWallpaper.id;
  }
}

export const useWallpaperStore = create<{
  selected: WallpaperId;
  select: (selected: WallpaperId) => void;
}>()((set) => ({
  selected: savedWallpaper(),
  select: (selected) => {
    try {
      window.localStorage.setItem(key, selected);
    } catch {
      // Keep the choice for the current session when storage is unavailable.
    }
    set({ selected });
  },
}));
