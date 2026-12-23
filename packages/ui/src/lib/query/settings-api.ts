import { createContext, useContext } from 'react';
import type { GatewayApi } from '../api';
import { panelApi } from './client';

export const SettingsApi = createContext<GatewayApi | undefined>(undefined);
export function useGatewayApi() {
  return useContext(SettingsApi) ?? panelApi();
}
