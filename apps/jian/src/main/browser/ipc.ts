import { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain } from 'electron';
import type { BrowserAction, BrowserBounds, BrowserScope } from '../../shared/browser';
import { webAddress } from './address';
import type { InspectorBrowser } from './inspector-browser';

const id = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512;

function scope(value: unknown): value is BrowserScope {
  if (!value || typeof value !== 'object') return false;
  const { gatewayId, agentId, conversationId } = value as Partial<BrowserScope>;
  return id(gatewayId) && id(agentId) && (conversationId === null || id(conversationId));
}

const address = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 8192;

function validAction(value: unknown): value is BrowserAction {
  if (!value || typeof value !== 'object') return false;
  const action = value as BrowserAction;
  switch (action.type) {
    case 'ensure-tab':
    case 'new-tab':
    case 'open-external':
    case 'copy-image':
      return true;
    case 'select':
    case 'close':
      return id(action.tabId);
    case 'navigate':
      return address(action.address);
    case 'command':
      return ['back', 'forward', 'reload', 'hard-reload', 'stop'].includes(action.command);
    case 'clear':
      return ['history', 'cookies', 'cache'].includes(action.data);
    case 'favorite':
      return (
        typeof action.on === 'boolean' &&
        address(action.place?.url) &&
        Boolean(webAddress(action.place.url)) &&
        address(action.place.title)
      );
    case 'forget':
      return address(action.url);
    default:
      return false;
  }
}

function validBounds(value: unknown): value is BrowserBounds | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const { x, y, width, height } = value as BrowserBounds;
  return [x, y, width, height].every(Number.isFinite);
}

export function registerBrowserIpc(
  browser: InspectorBrowser,
  isMainFrame: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean,
) {
  ipcMain.handle('inspector-browser:show', (event, value: unknown, adopt: unknown) => {
    if (!isMainFrame(event) || !scope(value)) throw new Error('Invalid browser conversation.');
    return browser.show(value, adopt === true);
  });
  ipcMain.handle('inspector-browser:action', (event, key: unknown, action: unknown) => {
    if (!isMainFrame(event) || typeof key !== 'string' || !validAction(action)) {
      throw new Error('Invalid browser action.');
    }
    return browser.action(key, action);
  });
  ipcMain.on('inspector-browser:layout', (event, key: unknown, tabId: unknown, rect: unknown) => {
    if (isMainFrame(event) && typeof key === 'string' && id(tabId) && validBounds(rect)) {
      browser.layout(key, tabId, rect);
    }
  });
  ipcMain.handle('inspector-browser:snapshot', (event, key: unknown, tabId: unknown) => {
    if (!isMainFrame(event) || typeof key !== 'string' || !id(tabId)) return null;
    return browser.snapshot(key, tabId);
  });
}
