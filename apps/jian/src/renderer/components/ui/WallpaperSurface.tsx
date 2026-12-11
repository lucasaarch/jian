import type { ReactNode } from 'react';
import { findWallpaperOption, wallpaperImage, wallpaperStyle } from '../../lib/wallpapers';
import { useWallpaperStore } from '../../stores/wallpaperStore';
import { WallpaperMark } from './WallpaperMark';

export function WallpaperSurface({ children }: { children: ReactNode }) {
  const option = useWallpaperStore(({ selected }) => findWallpaperOption(selected));
  const wallpaper = option.id === 'none' ? undefined : option;
  return (
    <div
      data-workspace-wallpaper={wallpaper?.id}
      className="relative isolate flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
    >
      {wallpaper ? (
        <div
          aria-hidden="true"
          data-wallpaper-image
          className={`pointer-events-none absolute inset-0 -z-10 opacity-70 dark:opacity-35 ${wallpaperImage}`}
          style={wallpaperStyle(wallpaper)}
        >
          {wallpaper.id === 'jian-emblem' ? <WallpaperMark /> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}
