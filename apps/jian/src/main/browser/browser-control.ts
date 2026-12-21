import { setTimeout as wait } from 'node:timers/promises';
import type { InspectorCommand, InspectorReply } from '../../shared/browser';
import { addressFrom } from './address';
import type { InspectorBrowser } from './inspector-browser';
import { BrowserControlError, controlPage } from './page-control';

const pageActions = ['click', 'hover', 'fill', 'select', 'press', 'scroll'];
const navigationActions = ['back', 'forward', 'reload'];
const pageKeys = [
  'Enter',
  'Tab',
  'Escape',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
];

function validPageAction(value: unknown, allowNavigation = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { action, key, direction, ref, text } = value as Record<string, unknown>;
  return (
    (pageActions.includes(String(action)) ||
      (allowNavigation && navigationActions.includes(String(action)))) &&
    (key === undefined || pageKeys.includes(String(key))) &&
    (direction === undefined || direction === 'up' || direction === 'down') &&
    (ref === undefined || (typeof ref === 'string' && ref.length > 0 && ref.length <= 64)) &&
    (text === undefined || (typeof text === 'string' && text.length <= 8000)) &&
    (action === 'scroll' ||
      navigationActions.includes(String(action)) ||
      typeof ref === 'string') &&
    ((action !== 'fill' && action !== 'select') || typeof text === 'string') &&
    (action !== 'press' || typeof key === 'string') &&
    (action !== 'scroll' || direction === 'up' || direction === 'down')
  );
}

export function validControl(value: unknown): value is InspectorCommand {
  if (!value || typeof value !== 'object') return false;
  const command = value as InspectorCommand;
  if (!command.input || typeof command.input !== 'object' || Array.isArray(command.input))
    return false;
  const string = (value: unknown, max: number) =>
    value === undefined || (typeof value === 'string' && value.length <= max);
  switch (command.tool) {
    case 'browser_open': {
      const { address, newTab, tabId } = command.input;
      return (
        string(address, 8192) &&
        string(tabId, 128) &&
        (newTab === undefined || typeof newTab === 'boolean') &&
        !(newTab && tabId)
      );
    }
    case 'browser_snapshot': {
      const { filter, interactive, offset } = command.input;
      return (
        string(filter, 200) &&
        (interactive === undefined || typeof interactive === 'boolean') &&
        (offset === undefined || (Number.isSafeInteger(offset) && offset >= 0))
      );
    }
    case 'browser_act':
      return validPageAction(command.input, true);
    case 'browser_actions': {
      const { actions: sequence } = command.input;
      return (
        Array.isArray(sequence) &&
        sequence.length > 0 &&
        sequence.length <= 8 &&
        sequence.every((action) => validPageAction(action))
      );
    }
    default:
      return false;
  }
}

export async function controlBrowser(
  browser: InspectorBrowser,
  key: string,
  command: InspectorCommand,
  signal: AbortSignal,
): Promise<InspectorReply> {
  function current() {
    signal.throwIfAborted();
    const target = browser.controlTarget(key);
    if (!target)
      throw new BrowserControlError('Return to the active conversation in Jian Desktop.');
    return target;
  }
  const initial = current();
  if (command.tool === 'browser_open') {
    const { tabId, address, newTab } = command.input;
    if (address !== undefined && !addressFrom(address))
      return { error: 'Use an HTTP(S) URL without credentials or a search term.' };
    if (tabId && !initial.tabs.some((tab) => tab.id === tabId))
      return { error: 'That tab is no longer available.' };
    if (tabId) await browser.action(key, { type: 'select', tabId });
    else await browser.action(key, { type: newTab ? 'new-tab' : 'ensure-tab' });
    if (address) await browser.action(key, { type: 'navigate', address });
  }
  const tab = current().tab;
  if (!tab) return { error: 'Open a tab first with browser_open.' };
  function list() {
    return {
      result: current()
        .tabs.map(
          (item) =>
            (item === tab ? '* ' : '  ') +
            item.id +
            ' ' +
            (item.title || 'New tab').slice(0, 180) +
            ' ' +
            item.url.slice(0, 500),
        )
        .join('\n')
        .slice(0, 4000),
    };
  }
  if (!tab.url)
    return command.tool === 'browser_open'
      ? list()
      : { error: 'Open a page first with browser_open.' };
  // The Inspector may be opening or changing tabs. Never run input in a hidden view.
  const deadline = Date.now() + 2500;
  while (!current().visible && !tab.error && current().tab === tab && Date.now() < deadline)
    await wait(25, undefined, { signal });
  if (tab.error) return { error: tab.error };
  const view = tab.view;
  if (!view) return { error: 'The browser page is not visible.' };
  function check() {
    const target = current();
    if (target.tab !== tab || target.tab?.view !== view || !target.visible)
      throw new BrowserControlError('The visible browser tab changed. Inspect the page again.');
  }
  check();
  const contents = view.webContents;
  async function settle() {
    const until = Date.now() + 8000;
    while (contents.isLoadingMainFrame() && Date.now() < until) {
      await wait(50, undefined, { signal });
      check();
    }
    check();
    if (tab?.error) throw new BrowserControlError(tab.error);
    if (contents.isLoadingMainFrame())
      throw new BrowserControlError('The page is still loading. Inspect it again shortly.');
  }
  async function settleAfterAction() {
    // Let Chromium report a navigation started by the input before a sequence
    // can send another action into the document being replaced.
    await wait(75, undefined, { signal });
    await settle();
  }

  await settle();
  if (command.tool === 'browser_open') {
    const page = await pageSnapshot(contents, signal, check);
    return {
      result: [
        list().result,
        contents.getTitle().slice(0, 180),
        contents.getURL().slice(0, 500),
        page,
      ]
        .join('\n')
        .slice(0, 20_000),
    };
  }
  if (command.tool === 'browser_act') {
    const { action } = command.input;
    if (action === 'back' || action === 'forward' || action === 'reload') {
      if (
        (action === 'back' && !contents.navigationHistory.canGoBack()) ||
        (action === 'forward' && !contents.navigationHistory.canGoForward())
      )
        return { error: 'There is no page in that direction.' };
      await browser.action(key, { type: 'command', command: action });
      await settle();
      const page = await pageSnapshot(contents, signal, check);
      return {
        result: [
          list().result,
          contents.getTitle().slice(0, 180),
          contents.getURL().slice(0, 500),
          page,
        ]
          .join('\n')
          .slice(0, 20_000),
      };
    }
  }
  const url = contents.getURL();
  const pageCheck = () => {
    check();
    if (contents.getURL() !== url || contents.isLoadingMainFrame())
      throw new BrowserControlError('The page changed. Inspect it again to verify the outcome.');
  };
  const action = command.tool === 'browser_act' || command.tool === 'browser_actions';
  const text = await controlPage(
    contents,
    command,
    action ? check : pageCheck,
    signal,
    action ? settleAfterAction : undefined,
  );
  check();
  return {
    result: [contents.getTitle().slice(0, 180), contents.getURL().slice(0, 500), text].join('\n'),
  };
}

function pageSnapshot(contents: Electron.WebContents, signal: AbortSignal, check: () => void) {
  const url = contents.getURL();
  return controlPage(
    contents,
    { tool: 'browser_snapshot', input: {} },
    () => {
      check();
      if (contents.getURL() !== url || contents.isLoadingMainFrame())
        throw new BrowserControlError('The page changed. Inspect it again to verify the outcome.');
    },
    signal,
  );
}
