import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SLIDE, slidePage } from '../../lib/artifactDocument';
import { ToolbarButton } from '../ToolbarButton';
import { ArtifactFrame } from './ArtifactFrame';

/** Slides, one at a time, as large as there is room for. */
export function DeckView({
  gatewayUrl,
  slides,
  title,
  onFailed,
  onLink,
}: {
  gatewayUrl: string;
  slides: string[];
  title: string;
  onFailed?: (why: string) => void;
  onLink?: (href: string) => void;
}) {
  const stage = useRef<HTMLElement>(null);
  const [chosen, setChosen] = useState(0);
  const at = Math.min(chosen, slides.length - 1);
  const [room, setRoom] = useState<HTMLElement | null>(null);
  const [scale, setScale] = useState(0);
  const page = useMemo(() => slidePage(slides[at] ?? ''), [slides, at]);
  const step = (by: number) => setChosen(Math.max(0, Math.min(slides.length - 1, at + by)));

  // The button pressed may be over now, and take the keys away with it.
  const press = (by: number) => {
    step(by);
    stage.current?.focus();
  };

  useLayoutEffect(() => {
    if (!room) return;
    const measure = () =>
      setScale(Math.min(room.clientWidth / SLIDE.width, room.clientHeight / SLIDE.height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(room);
    return () => observer.disconnect();
  }, [room]);

  return (
    <section
      ref={stage}
      aria-label={title}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys go through the slides.
      tabIndex={0}
      onKeyDown={({ key }) => {
        if (key === 'ArrowRight' || key === 'ArrowDown') step(1);
        else if (key === 'ArrowLeft' || key === 'ArrowUp') step(-1);
      }}
      className="flex size-full min-h-0 flex-col gap-3 p-4 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <div ref={setRoom} className="relative grid min-h-0 flex-1 place-items-center">
        <div
          className="overflow-hidden rounded-lg bg-white shadow-glass"
          style={{ width: SLIDE.width * scale, height: SLIDE.height * scale }}
        >
          <ArtifactFrame
            gatewayUrl={gatewayUrl}
            title={`Slide ${at + 1}`}
            page={page}
            className="origin-top-left"
            style={{ ...SLIDE, transform: `scale(${scale})` }}
            onFailed={onFailed}
            onLink={onLink}
          />
        </div>
      </div>
      <div className="flex items-center justify-center gap-2 text-xs text-muted tabular-nums">
        <ToolbarButton
          icon={ChevronLeft}
          label="Previous slide"
          disabled={at === 0}
          onClick={() => press(-1)}
        />
        <span role="status">
          {at + 1} of {slides.length}
        </span>
        <ToolbarButton
          icon={ChevronRight}
          label="Next slide"
          disabled={at === slides.length - 1}
          onClick={() => press(1)}
        />
      </div>
    </section>
  );
}
