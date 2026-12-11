import { Check, ImageOff } from 'lucide-react';
import { useId } from 'react';
import { wallpaperImage, wallpaperOptions, wallpaperStyle } from '../../lib/wallpapers';
import { useWallpaperStore } from '../../stores/wallpaperStore';
import { Card } from '../ui/Card';
import { WallpaperMark } from '../ui/WallpaperMark';

export function WallpaperSettings() {
  const name = useId();
  const selected = useWallpaperStore((state) => state.selected);
  const select = useWallpaperStore((state) => state.select);
  return (
    <Card>
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1 text-sm font-medium">Wallpaper</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {wallpaperOptions.map((wallpaper) => (
            <label key={wallpaper.id} className="relative grid min-w-0 cursor-pointer gap-1.5">
              <input
                type="radio"
                name={name}
                checked={selected === wallpaper.id}
                onChange={() => select(wallpaper.id)}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className={`relative grid aspect-video place-items-center rounded-control border border-glass-edge bg-canvas peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${wallpaperImage}`}
                style={wallpaper.id === 'none' ? undefined : wallpaperStyle(wallpaper)}
              >
                {wallpaper.id === 'none' ? <ImageOff size={20} className="text-muted" /> : null}
                {wallpaper.id === 'jian-emblem' ? <WallpaperMark /> : null}
                {selected === wallpaper.id ? (
                  <span className="absolute right-1.5 bottom-1.5 grid size-5 place-items-center rounded-full bg-accent text-on-accent">
                    <Check size={13} />
                  </span>
                ) : null}
              </span>
              <span className="text-sm text-muted peer-checked:text-ink">{wallpaper.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </Card>
  );
}
