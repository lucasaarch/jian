import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect } from 'react';
import type { Platform } from '../stores/appStore';
import { useAppStore } from '../stores/appStore';

export type { Platform } from '../stores/appStore';

export interface TauriContext {
  tauri: ReturnType<typeof getCurrentWindow> | null;
  platform: Platform;
}

const tauri = isTauri() ? getCurrentWindow() : null;
let platformPromise: Promise<Platform> | undefined;

function getPlatform(): Promise<Platform> {
  platformPromise ??= invoke<Platform>('get_platform').catch((error: unknown) => {
    platformPromise = undefined;
    throw error;
  });
  return platformPromise;
}

export function useTauri(): TauriContext {
  const platform = useAppStore((state) => state.platform);
  const setPlatform = useAppStore((state) => state.setPlatform);

  useEffect(() => {
    if (!tauri) {
      return;
    }

    let active = true;
    void getPlatform()
      .then((currentPlatform) => {
        if (active) {
          setPlatform(currentPlatform);
        }
      })
      .catch((error: unknown) => {
        console.error('Could not detect the Jian Desktop platform.', error);
      });

    return () => {
      active = false;
    };
  }, [setPlatform]);

  return { tauri, platform };
}
