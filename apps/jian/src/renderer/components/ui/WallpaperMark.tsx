import jianMark from '../../assets/jian.svg';

/** Uses the real Jian silhouette at the same anchor in the gallery and the window. */
export function WallpaperMark() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute top-[26%] left-[56%] aspect-square w-[15%] max-w-[18dvh] -translate-x-1/2 -translate-y-1/2 bg-linear-to-br from-ink/65 via-ink/40 to-ink/20 mask-contain mask-center mask-no-repeat"
      style={{ maskImage: `url("${jianMark}")` }}
    />
  );
}
