import { motion, type Variants } from 'motion/react';
import type { CSSProperties } from 'react';

/** Each begins where the one before is under way, so no edge of any of them shows. */
const LAYERS = [
  { blur: 1.5, from: 0, to: 45 },
  { blur: 4, from: 22, to: 72 },
  { blur: 10, from: 48, to: 100 },
];
/** How much of the ground is over it, along the way: an ease, and not a line. */
const TINT = [0, 2, 7, 16, 30, 47, 64, 78, 88];
// A shorter transition needs a smaller blur radius to keep the edge soft.
const FULL_BLUR_LENGTH = 64;

/** Where what scrolls goes by under something: little by little out of focus, and into the ground. */
export function Veil({
  edge,
  className = '',
  fadeLength,
  variants,
}: {
  edge: 'top' | 'bottom';
  className?: string;
  fadeLength?: string;
  variants?: Variants;
}) {
  const way = `to ${edge}`;
  // Toolbars that overlap the scroller can reach full strength before the container ends.
  const stop = (percentage: number) =>
    fadeLength ? `calc(${fadeLength} * ${percentage / 100})` : `${percentage}%`;
  const tint = TINT.map(
    (share, at) =>
      `color-mix(in srgb, var(--veil, var(--surface, var(--canvas))) ${share}%, transparent) ${stop((at * 100) / (TINT.length - 1))}`,
  );
  return (
    <div
      aria-hidden="true"
      data-veil={edge}
      className={`pointer-events-none absolute inset-x-0 ${className}`}
    >
      {LAYERS.map(({ blur, from, to }) => {
        const mask = `linear-gradient(${way}, transparent ${stop(from)}, #000 ${stop(to)})`;
        const radius = fadeLength
          ? `min(${blur}px, calc(${fadeLength} * ${blur / FULL_BLUR_LENGTH}))`
          : `${blur}px`;
        const style: CSSProperties = {
          backdropFilter: `blur(${radius})`,
          WebkitBackdropFilter: `blur(${radius})`,
          maskImage: mask,
          WebkitMaskImage: mask,
        };
        // Fade each layer so the wrapper never becomes a backdrop root.
        return (
          <motion.div key={blur} variants={variants} className="absolute inset-0" style={style} />
        );
      })}
      <motion.div
        variants={variants}
        className="absolute inset-0"
        style={{ backgroundImage: `linear-gradient(${way}, ${tint.join(', ')})` }}
      />
    </div>
  );
}
