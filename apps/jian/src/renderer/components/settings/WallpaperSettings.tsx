import { ScrollStrip } from '@jian/ui/scroll-strip';
import { Check, ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useEffect, useId, useRef, useState } from 'react';
import { wallpaperImage, wallpaperOptions, wallpaperStyle } from '../../lib/wallpapers';
import { useWallpaperStore } from '../../stores/wallpaperStore';
import { Card } from '../ui/Card';
import { ToolbarButton } from '../ui/ToolbarButton';

export function WallpaperSettings() {
  const name = useId();
  const headingId = useId();
  const stripId = useId();
  const strip = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const [edges, setEdges] = useState({ previous: false, next: false });
  const selected = useWallpaperStore((state) => state.selected);
  const select = useWallpaperStore((state) => state.select);
  useEffect(() => {
    const viewport = strip.current;
    if (!viewport) return;
    const measure = () => {
      const previous = viewport.scrollLeft > 1;
      const next = viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - 1;
      setEdges((current) =>
        current.previous === previous && current.next === next ? current : { previous, next },
      );
    };
    const resize = new ResizeObserver(measure);
    resize.observe(viewport);
    viewport.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      resize.disconnect();
      viewport.removeEventListener('scroll', measure);
    };
  }, []);

  function browse(direction: -1 | 1) {
    const viewport = strip.current;
    if (!viewport) return;
    viewport.scrollBy({
      left: direction * viewport.clientWidth * 0.85,
      behavior: reducedMotion ? 'instant' : 'smooth',
    });
  }

  return (
    <Card as="section" className="grid grid-cols-1 gap-2" aria-labelledby={headingId}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-medium">
          Wallpaper
        </h2>
        <div className="flex items-center gap-1">
          <ToolbarButton
            label="Previous wallpapers"
            icon={ChevronLeft}
            aria-controls={stripId}
            disabled={!edges.previous}
            onClick={() => browse(-1)}
          />
          <ToolbarButton
            label="Next wallpapers"
            icon={ChevronRight}
            aria-controls={stripId}
            disabled={!edges.next}
            onClick={() => browse(1)}
          />
        </div>
      </div>
      <ScrollStrip
        ref={strip}
        id={stripId}
        role="radiogroup"
        aria-labelledby={headingId}
        active={selected}
        className="flex min-w-0 gap-3 p-0.5"
      >
        {wallpaperOptions.map((wallpaper) => (
          <label
            key={wallpaper.id}
            aria-current={selected === wallpaper.id || undefined}
            className="relative grid w-[clamp(10rem,42%,16rem)] shrink-0 cursor-pointer gap-1.5"
          >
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
              {selected === wallpaper.id ? (
                <span className="absolute right-1.5 bottom-1.5 grid size-5 place-items-center rounded-full bg-accent text-on-accent">
                  <Check size={13} />
                </span>
              ) : null}
            </span>
            <span className="text-sm text-muted peer-checked:text-ink">{wallpaper.name}</span>
          </label>
        ))}
      </ScrollStrip>
    </Card>
  );
}
