import { expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, Menu: {} }));

import { appShortcut, handleAppShortcuts } from './app-menu';

const input = (key: string, modifiers: Partial<Electron.Input> = {}) =>
  ({ type: 'keyDown', key, ...modifiers }) as Electron.Input;

it.each([
  [input('r', { meta: true }), 'darwin', 'restart-gateway'],
  [input('r', { control: true }), 'win32', 'restart-gateway'],
  [input('r', { control: true }), 'linux', 'restart-gateway'],
  [input('R', { meta: true, shift: true }), 'darwin', 'restart-gateway'],
  [input('r', { meta: true, alt: true }), 'darwin', undefined],
  [input('r', { control: true }), 'darwin', undefined],
  [input('+', { meta: true }), 'darwin', 'zoom-in'],
  [input('=', { meta: true }), 'darwin', 'zoom-in'],
  [input('-', { meta: true }), 'darwin', 'zoom-out'],
  [input('0', { meta: true }), 'darwin', 'zoom-reset'],
  [input('F5'), 'darwin', 'block'],
] as const)('maps %s on %s to %s', (key, platform, expected) => {
  expect(appShortcut(key, platform)).toBe(expected);
});

it('ignores non-keydown events', () => {
  expect(appShortcut({ type: 'keyUp', key: 'r' } as Electron.Input, 'darwin')).toBeUndefined();
});

it('runs the gateway restart callback for the reload shortcut and clamps zoom', () => {
  let beforeInput: ((event: { preventDefault(): void }, input: Electron.Input) => void) | undefined;
  let level = 5;
  const preventDefault = vi.fn();
  const setZoomLevel = vi.fn((next: number) => {
    level = next;
  });
  const restartLocal = vi.fn();
  const window = {
    webContents: {
      on: (_event: string, listener: typeof beforeInput) => {
        beforeInput = listener;
      },
      setZoomLevel,
      getZoomLevel: () => level,
    },
  } as never;
  handleAppShortcuts(window, restartLocal);

  const modifier = process.platform === 'darwin' ? { meta: true } : { control: true };
  beforeInput?.({ preventDefault }, input('r', modifier));
  beforeInput?.({ preventDefault }, input('+', modifier));
  expect(restartLocal).toHaveBeenCalledOnce();
  expect(preventDefault).toHaveBeenCalledTimes(2);
  expect(setZoomLevel).toHaveBeenCalledWith(5);
  beforeInput?.({ preventDefault }, input('-', modifier));
  expect(setZoomLevel).toHaveBeenLastCalledWith(4);
});
