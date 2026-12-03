import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const Platform = {
  macos: 'macos',
  windows: 'windows',
  linux: 'linux',
  unknown: 'unknown',
} as const;
export type Platform = (typeof Platform)[keyof typeof Platform];

interface AppStore {
  platform: Platform;
  selectedGatewayUrl: string | null;
  lastConnectedGatewayUrl: string | null;
  setPlatform: (platform: Platform) => void;
  selectGateway: (url: string) => void;
  markGatewayConnected: (url: string) => void;
}

export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      platform: Platform.unknown,
      selectedGatewayUrl: null,
      lastConnectedGatewayUrl: null,
      setPlatform: (platform) => set({ platform }),
      selectGateway: (url) => set({ selectedGatewayUrl: url }),
      markGatewayConnected: (url) =>
        set({
          selectedGatewayUrl: url,
          lastConnectedGatewayUrl: url,
        }),
    }),
    {
      name: 'jian-app-context',
      partialize: (state) => ({
        lastConnectedGatewayUrl: state.lastConnectedGatewayUrl,
      }),
    },
  ),
);
