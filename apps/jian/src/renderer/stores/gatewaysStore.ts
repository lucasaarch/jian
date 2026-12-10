import { create } from 'zustand';
import type { GatewayConnection } from '../../shared/desktop';

export type GatewaySyncState =
  | 'connecting'
  | 'connected'
  | 'offline'
  | 'unauthorized'
  | 'unsupported';

interface GatewayView {
  connection: GatewayConnection;
  status: GatewaySyncState;
  hasCachedCatalog: boolean;
}

interface GatewaysState {
  gateways: ReadonlyMap<string, GatewayView>;
  setConnections: (connections: GatewayConnection[]) => void;
  setStatus: (id: string, status: GatewaySyncState) => void;
  setCachedCatalog: (id: string, cached: boolean) => void;
}

export const useGatewaysStore = create<GatewaysState>()((set, get) => {
  function update(id: string, changes: Partial<GatewayView>) {
    const { gateways } = get();
    const view = gateways.get(id);
    if (view) set({ gateways: new Map(gateways).set(id, { ...view, ...changes }) });
  }

  return {
    gateways: new Map(),
    setConnections(connections) {
      const { gateways } = get();
      set({
        gateways: new Map(
          connections.map((connection) => [
            connection.id,
            {
              status: 'connecting',
              hasCachedCatalog: false,
              ...gateways.get(connection.id),
              connection,
            },
          ]),
        ),
      });
    },
    setStatus(id, status) {
      if (get().gateways.get(id)?.status !== status) update(id, { status });
    },
    setCachedCatalog(id, hasCachedCatalog) {
      if (get().gateways.get(id)?.hasCachedCatalog !== hasCachedCatalog)
        update(id, { hasCachedCatalog });
    },
  };
});
