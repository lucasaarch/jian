/** What the buttons of a bar that open a list share, and the lists they open. */
export const popupTrigger =
  'flex h-8 min-w-0 items-center gap-2 rounded-control px-2.5 text-sm text-ink outline-none transition-colors enabled:hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press';

// Tailwind's translate and scale are properties of their own: `transform` would not animate them.
export const popupSurface =
  'origin-(--transform-origin) overflow-hidden rounded-panel border border-glass-edge bg-floating text-sm text-ink shadow-glass outline-none transition-[opacity,scale,translate] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] will-change-[opacity,scale,translate] data-ending-style:translate-y-1 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-160 data-ending-style:ease-in-out data-starting-style:translate-y-1 data-starting-style:scale-[0.97] data-starting-style:opacity-0 motion-reduce:transition-none';

export const popupOption =
  'flex min-h-7 w-full items-center gap-2.5 rounded-control px-2.5 py-1 text-sm outline-none select-none data-highlighted:bg-glass-press';
