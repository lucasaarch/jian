import type { CSSProperties } from 'react';

/** Each begins where the one before is under way, so no edge of any of them shows. */
const LAYERS = [
  { blur: 1.5, from: 0, to: 45 },
  { blur: 4, from: 22, to: 72 },
  { blur: 10, from: 48, to: 100 },
];
/** How much of the ground is over it, along the way: an ease, and not a line. */
const TINT = [0, 2, 7, 16, 30, 47, 64, 78, 88];

/** Where what scrolls goes by under something: little by little out of focus, and into the ground. */
export function Veil({ edge, className = '' }: { edge: 'top' | 'bottom'; className?: string }) {
  const way = `to ${edge}`;
  const tint = TINT.map(
    (share, at) =>
      `color-mix(in srgb, var(--veil, var(--surface, var(--canvas))) ${share}%, transparent) ${(at * 100) / (TINT.length - 1)}%`,
  );

  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 ${className}`}>
      {LAYERS.map(({ blur, from, to }) => {
        const mask = `linear-gradient(${way}, transparent ${from}%, #000 ${to}%)`;
        const style: CSSProperties = {
          backdropFilter: `blur(${blur}px)`,
          WebkitBackdropFilter: `blur(${blur}px)`,
          maskImage: mask,
          WebkitMaskImage: mask,
        };
        return <div key={blur} className="absolute inset-0" style={style} />;
      })}
      <div
        className="absolute inset-0"
        style={{ backgroundImage: `linear-gradient(${way}, ${tint.join(', ')})` }}
      />
    </div>
  );
}
