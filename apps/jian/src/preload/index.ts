import { contextBridge, ipcRenderer } from 'electron';
import type { BrowserShortcut, BrowserState } from '../shared/browser';
import type {
  DesktopBridge,
  DesktopUpdateState,
  GatewayConnection,
  GatewayState,
  NotificationTarget,
  TrackpadScrollPhase,
} from '../shared/desktop';

const bridge: DesktopBridge = {
  mcpOAuth: {
    prepare: () => ipcRenderer.invoke('mcp-oauth:prepare'),
    authorize: (id, url) => ipcRenderer.invoke('mcp-oauth:authorize', id, url),
    cancel: (id) => ipcRenderer.invoke('mcp-oauth:cancel', id),
  },
  browser: {
    control: (key, requestId, command) =>
      ipcRenderer.invoke('inspector-browser:control', key, requestId, command),
    cancelControl: (requestId) => ipcRenderer.send('inspector-browser:cancel', requestId),
    show: (scope, adopt) => ipcRenderer.invoke('inspector-browser:show', scope, adopt),
    action: (key, action) => ipcRenderer.invoke('inspector-browser:action', key, action),
    layout: (key, tabId, bounds) =>
      ipcRenderer.send('inspector-browser:layout', key, tabId, bounds),
    snapshot: (key, tabId) => ipcRenderer.invoke('inspector-browser:snapshot', key, tabId),
    cookieSources: () => ipcRenderer.invoke('inspector-browser:cookie-sources'),
    importCookies: (scope, source, hostname) =>
      ipcRenderer.invoke('inspector-browser:import-cookies', scope, source, hostname),
    onChanged: (listener) => {
      const changed = (_event: Electron.IpcRendererEvent, state: BrowserState) => listener(state);
      ipcRenderer.on('inspector-browser:changed', changed);
      return () => ipcRenderer.removeListener('inspector-browser:changed', changed);
    },
    onShortcut: (listener) => {
      const shortcut = (_event: Electron.IpcRendererEvent, key: BrowserShortcut) => listener(key);
      ipcRenderer.on('inspector-browser:shortcut', shortcut);
      return () => ipcRenderer.removeListener('inspector-browser:shortcut', shortcut);
    },
  },
  appVersion: () => ipcRenderer.invoke('desktop:app-version'),
  appUpdateState: () => ipcRenderer.invoke('desktop:app-update-state'),
  checkForAppUpdates: () => ipcRenderer.invoke('desktop:check-app-updates'),
  installAppUpdate: () => ipcRenderer.invoke('desktop:install-app-update'),
  onAppUpdateStateChange: (listener) => {
    const onStateChange = (_event: Electron.IpcRendererEvent, state: DesktopUpdateState) =>
      listener(state);
    ipcRenderer.on('desktop:app-update-state-changed', onStateChange);
    return () => ipcRenderer.removeListener('desktop:app-update-state-changed', onStateChange);
  },
  preferences: () => ipcRenderer.invoke('desktop:preferences'),
  setPreference: (key, checked) => ipcRenderer.invoke('desktop:set-preference', key, checked),
  showConversationNotice: (notice) => ipcRenderer.invoke('desktop:conversation-notice', notice),
  onConversationNoticeClick: (listener) => {
    const onClick = (_event: Electron.IpcRendererEvent, target: NotificationTarget) =>
      listener(target);
    ipcRenderer.on('desktop:conversation-notice-click', onClick);
    return () => ipcRenderer.removeListener('desktop:conversation-notice-click', onClick);
  },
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
  openLocalGatewayLogs: () => ipcRenderer.invoke('gateway:open-logs'),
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
  pickChatFolders: () => ipcRenderer.invoke('desktop:pick-chat-folders'),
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
