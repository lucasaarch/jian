import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '../shared/desktop';

const bridge: DesktopBridge = {
  gatewayState: () => ipcRenderer.invoke('gateway:state'),
  restartGateway: () => ipcRenderer.invoke('gateway:restart'),
  openCodexLogin: () => ipcRenderer.invoke('gateway:codex-login'),
  openLink: (url) => ipcRenderer.invoke('desktop:open-link', url),
};

contextBridge.exposeInMainWorld('jian', bridge);
