import type { BrowserBounds } from '../../shared/browser';

type ContentBounds = { width: number; height: number };

/** Convert host-webContents CSS pixels into native view coordinates at its current zoom. */
export function nativeBrowserBounds(
  bounds: BrowserBounds,
  zoomFactor: number,
  content: ContentBounds,
): BrowserBounds | null {
  if (
    !Number.isFinite(zoomFactor) ||
    zoomFactor <= 0 ||
    ![bounds.x, bounds.y, bounds.width, bounds.height, content.width, content.height].every(
      Number.isFinite,
    )
  )
    return null;

  const left = Math.max(0, Math.min(content.width, Math.round(bounds.x * zoomFactor)));
  const top = Math.max(0, Math.min(content.height, Math.round(bounds.y * zoomFactor)));
  const right = Math.max(
    0,
    Math.min(content.width, Math.round((bounds.x + bounds.width) * zoomFactor)),
  );
  const bottom = Math.max(
    0,
    Math.min(content.height, Math.round((bounds.y + bounds.height) * zoomFactor)),
  );
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
