import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, GatewayState } from '../shared/desktop';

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
  openLink: (url) => ipcRenderer.invoke('desktop:open-link', url),
};

contextBridge.exposeInMainWorld('jian', bridge);
