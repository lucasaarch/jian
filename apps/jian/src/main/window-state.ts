import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { BrowserWindow, Display, Point, Rectangle } from 'electron';

interface WindowDisplay {
  id: number;
  offset: Point;
}

interface WindowState {
  bounds: Rectangle;
  maximized: boolean;
  display?: WindowDisplay;
}

const SAVE_DELAY_MS = 300;
const isCoordinate = (value: number) => Number.isInteger(value) && (value | 0) === value;

export function readWindowState(file: string): WindowState | undefined {
  try {
    const { bounds, maximized, display } = JSON.parse(readFileSync(file, 'utf8'));
    const { x, y, width, height } = bounds;
    if (![x, y, width, height].every(isCoordinate) || width <= 0 || height <= 0) return;
    const offset = display?.offset;
    const savedDisplay =
      Number.isSafeInteger(display?.id) &&
      offset &&
      isCoordinate(offset.x) &&
      isCoordinate(offset.y)
        ? { id: display.id, offset: { x: offset.x, y: offset.y } }
        : undefined;
    return {
      bounds: { x, y, width, height },
      maximized: maximized === true,
      display: savedDisplay,
    };
  } catch {
    // A missing or invalid state file should never prevent the window from opening.
  }
}

export function fitWindowBounds(
  bounds: Rectangle,
  workArea: Rectangle,
  minimum: Pick<Rectangle, 'width' | 'height'>,
): Rectangle {
  const width = Math.max(minimum.width, Math.min(bounds.width, workArea.width));
  const height = Math.max(minimum.height, Math.min(bounds.height, workArea.height));
  return {
    x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height)),
    width,
    height,
  };
}

type WorkArea = Pick<Display, 'id' | 'workArea'>;
type WindowScreens = {
  getAllDisplays(): WorkArea[];
  getDisplayMatching(bounds: Rectangle): WorkArea;
};

export function restoreWindowBounds(
  state: WindowState,
  screens: WindowScreens,
  minimum: Pick<Rectangle, 'width' | 'height'>,
): Rectangle {
  const display = state.display;
  const savedMonitor = display && screens.getAllDisplays().find(({ id }) => id === display.id);
  if (!display || !savedMonitor) {
    return fitWindowBounds(
      state.bounds,
      screens.getDisplayMatching(state.bounds).workArea,
      minimum,
    );
  }
  const { workArea } = savedMonitor;
  return fitWindowBounds(
    {
      ...state.bounds,
      x: workArea.x + display.offset.x,
      y: workArea.y + display.offset.y,
    },
    workArea,
    minimum,
  );
}

export function saveWindowState(
  window: BrowserWindow,
  file: string,
  screen: Pick<WindowScreens, 'getDisplayMatching'>,
): void {
  let pending: ReturnType<typeof setTimeout> | undefined;
  let saved: string | undefined;
  let lastVisible: WindowState | undefined;

  function capture(): WindowState {
    if (window.isMinimized() && lastVisible) return lastVisible;
    const bounds = window.getNormalBounds();
    // Maximized windows can move displays while Electron retains older normal bounds.
    const monitor = screen.getDisplayMatching(window.isMinimized() ? bounds : window.getBounds());
    const normalWorkArea = screen.getDisplayMatching(bounds).workArea;
    return {
      bounds,
      maximized: window.isMaximized(),
      display: {
        id: monitor.id,
        offset: { x: bounds.x - normalWorkArea.x, y: bounds.y - normalWorkArea.y },
      },
    };
  }

  function save() {
    clearTimeout(pending);
    const state = JSON.stringify(capture());
    if (state === saved) return;
    try {
      // Write beside the destination so an interrupted save leaves the last state usable.
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, state, { mode: 0o600 });
      renameSync(temporary, file);
      saved = state;
    } catch (error) {
      console.error('Could not save the window state.', error);
    }
  }

  function scheduleSave() {
    if (!window.isMinimized()) lastVisible = capture();
    clearTimeout(pending);
    pending = setTimeout(save, SAVE_DELAY_MS);
    pending.unref();
  }

  window.on('move', scheduleSave);
  window.on('resize', scheduleSave);
  window.on('maximize', scheduleSave);
  window.on('unmaximize', scheduleSave);
  window.on('close', save);
  window.once('closed', () => clearTimeout(pending));
}
