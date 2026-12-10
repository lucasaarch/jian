import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopBridge,
  GatewayConnection,
  GatewayState,
  TrackpadScrollPhase,
} from '../shared/desktop';

const bridge: DesktopBridge = {
  gatewayState: () => ipcRenderer.invoke('gateway:state'),
  onGatewayStateChange: (listener) => {
    const onStateChange = (_event: Electron.IpcRendererEvent, state: GatewayState) =>
      listener(state);
    ipcRenderer.on('gateway:state-changed', onStateChange);
    return () => {
      ipcRenderer.removeListener('gateway:state-changed', onStateChange);
    };
  },
  restartGateway: () => ipcRenderer.invoke('gateway:restart'),
  listGateways: () => ipcRenderer.invoke('gateways:list'),
  connectGateway: (input) => ipcRenderer.invoke('gateways:connect', input),
  disconnectGateway: (id) => ipcRenderer.invoke('gateways:disconnect', id),
  clearGatewayCache: (id, groups) => ipcRenderer.invoke('gateways:clear-cache', id, groups),
  onGatewaysChange: (listener) => {
    const onChange = (_event: Electron.IpcRendererEvent, connections: GatewayConnection[]) =>
      listener(connections);
    ipcRenderer.on('gateways:changed', onChange);
    return () => {
      ipcRenderer.removeListener('gateways:changed', onChange);
    };
  },
  openLink: (url) => ipcRenderer.invoke('desktop:open-link', url),
  onTrackpadScrollPhase: (listener) => {
    const onPhase = (_event: Electron.IpcRendererEvent, phase: TrackpadScrollPhase) =>
      listener(phase);
    ipcRenderer.on('desktop:trackpad-scroll-phase', onPhase);
    return () => {
      ipcRenderer.removeListener('desktop:trackpad-scroll-phase', onPhase);
    };
  },
};

contextBridge.exposeInMainWorld('jian', bridge);
