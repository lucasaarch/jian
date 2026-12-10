import { useRef } from 'react';

const STEP = 32;

/** A column's edge: dragged, moved with the arrow keys, or double-clicked back to its default. */
export function ResizeHandle({
  label,
  edge,
  value,
  min,
  max,
  onResize,
  onReset,
}: {
  label: string;
  /** Which edge of its column it is. */
  edge: 'left' | 'right';
  value: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const toward = edge === 'right' ? 1 : -1;
  const resize = (width: number) => onResize(Math.round(Math.max(min, Math.min(width, max))));
  const finish = () => {
    drag.current = null;
  };

  return (
    <hr
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={Math.round(max)}
      tabIndex={0}
      className={`absolute inset-y-0 z-20 m-0 h-full w-2 cursor-col-resize touch-none border-0 bg-transparent transition-colors [app-region:no-drag] after:absolute after:inset-y-0 after:w-px after:bg-transparent after:transition-colors hover:after:bg-muted/50 focus-visible:outline-none focus-visible:after:bg-accent ${edge === 'right' ? 'right-0 after:right-0' : 'left-0 after:left-0'}`}
      onDoubleClick={onReset}
      // Or the drag would select the text it passes over: capturing the pointer does not stop that.
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        resize(value + (event.key === 'ArrowRight' ? STEP : -STEP) * toward);
      }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: value };
      }}
      onPointerMove={(event) => {
        if (drag.current) resize(drag.current.width + (event.clientX - drag.current.x) * toward);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    />
  );
}
