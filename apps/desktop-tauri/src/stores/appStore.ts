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
  completedWelcomeGateways: string[];
  setPlatform: (platform: Platform) => void;
  selectGateway: (url: string) => void;
  markGatewayConnected: (url: string) => void;
  markWelcomeCompleted: (gatewayUrl: string) => void;
}

export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      platform: Platform.unknown,
      selectedGatewayUrl: null,
      lastConnectedGatewayUrl: null,
      completedWelcomeGateways: [],
      setPlatform: (platform) => set({ platform }),
      selectGateway: (url) => set({ selectedGatewayUrl: url }),
      markGatewayConnected: (url) =>
        set({
          selectedGatewayUrl: url,
          lastConnectedGatewayUrl: url,
        }),
      markWelcomeCompleted: (gatewayUrl) =>
        set((state) => ({
          completedWelcomeGateways: state.completedWelcomeGateways.includes(gatewayUrl)
            ? state.completedWelcomeGateways
            : [...state.completedWelcomeGateways, gatewayUrl],
        })),
    }),
    {
      name: 'jian-app-context',
      partialize: (state) => ({
        lastConnectedGatewayUrl: state.lastConnectedGatewayUrl,
        completedWelcomeGateways: state.completedWelcomeGateways,
      }),
    },
  ),
);
