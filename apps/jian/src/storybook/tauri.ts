import { fn, mocked } from 'storybook/test';
import { type Platform, type TauriContext, useTauri } from '../hooks/useTauri';

export function mockTauri(platform: Platform, initiallyMaximized = false) {
  let maximized = initiallyMaximized;
  let resizeListener: (() => void) | undefined;

  const actions = {
    minimize: fn(async () => undefined),
    toggleMaximize: fn(async () => {
      maximized = !maximized;
      resizeListener?.();
    }),
    close: fn(async () => undefined),
    isMaximized: fn(async () => maximized),
    onResized: fn(async (listener: () => void) => {
      resizeListener = listener;
      return () => {
        resizeListener = undefined;
      };
    }),
  };

  const context: TauriContext = {
    tauri: actions as unknown as NonNullable<TauriContext['tauri']>,
    platform,
  };

  mocked(useTauri).mockReturnValue(context);

  return actions;
}

export function mockWeb() {
  mocked(useTauri).mockReturnValue({ tauri: null, platform: 'unknown' });
}
