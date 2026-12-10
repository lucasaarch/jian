/** What the content needs to be read. The sidebar and the inspector give way to it. */
export const MIN_CONTENT = 400;
export const SIDEBAR = { min: 256, max: 420, initial: 256 };
export const INSPECTOR = { min: 300, initialMax: 800 };
export const RAIL = 52;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, Math.max(min, max)));

export interface ShellLayout {
  /** Too narrow for a sidebar beside the content: it floats over it. */
  compact: boolean;
  sidebar: number;
  sidebarMax: number;
  inspector: number;
  inspectorMax: number;
  /** No room for the inspector beside the content: it takes its place. */
  full: boolean;
}

/** How a window this wide is shared out. A width the person chose is kept, and shown as it fits. */
export function shareOut(
  area: number,
  sidebar: { shown: boolean; chosen: number | null },
  inspector: { shown: boolean; chosen: number | null },
): ShellLayout {
  const compact = area < SIDEBAR.min + MIN_CONTENT;
  const beside = area - MIN_CONTENT;
  const besideBoth = beside - (inspector.shown ? INSPECTOR.min : 0);
  // With the inspector in the content's place there is nothing of its to save.
  const sidebarMax = Math.min(SIDEBAR.max, besideBoth >= SIDEBAR.min ? besideBoth : beside);
  const sidebarWidth = compact
    ? Math.min(SIDEBAR.initial, area)
    : clamp(sidebar.chosen ?? SIDEBAR.initial, SIDEBAR.min, sidebarMax);
  const left = area - (sidebar.shown && !compact ? sidebarWidth : 0);
  const room = left - MIN_CONTENT;
  const full = room < INSPECTOR.min;
  return {
    compact,
    sidebar: sidebarWidth,
    sidebarMax: Math.max(SIDEBAR.min, sidebarMax),
    inspector: full
      ? left
      : clamp(
          inspector.chosen ?? Math.min(INSPECTOR.initialMax, Math.round(left / 2)),
          INSPECTOR.min,
          room,
        ),
    inspectorMax: Math.max(INSPECTOR.min, room),
    full,
  };
}
