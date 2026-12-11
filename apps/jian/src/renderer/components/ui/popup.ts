/** What the buttons of a bar that open a list share, and the lists they open. */
export const popupTrigger =
  'flex h-8 min-w-0 items-center gap-2 rounded-full px-2.5 text-[13px] text-ink outline-none transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press';

// Tailwind's translate and scale are properties of their own: `transform` would not animate them.
export const popupSurface =
  'origin-(--transform-origin) overflow-hidden rounded-2xl border border-glass-edge bg-surface text-[13px] text-ink shadow-glass outline-none transition-[opacity,scale,translate] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] will-change-[opacity,scale,translate] data-ending-style:translate-y-1 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-160 data-ending-style:ease-in-out data-starting-style:translate-y-1 data-starting-style:scale-[0.97] data-starting-style:opacity-0 motion-reduce:transition-none';

export const popupOption =
  'flex w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 py-2 outline-none select-none data-highlighted:bg-glass-press';
