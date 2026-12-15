import type { WebContents } from 'electron';
import type { InspectorCommand } from '../../shared/browser';
import { describePage, matches, type Target } from './accessibility';

type Act = Extract<InspectorCommand, { tool: 'browser_act' }>['input'];
const snapshots = new WeakMap<WebContents, Map<string, Target>>();
export function forgetSnapshot(contents: WebContents) {
  snapshots.delete(contents);
}

export class BrowserControlError extends Error {}
const stale = 'This ref is stale. Take a new browser_snapshot.';
const keys = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Space: 32,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Backspace: 8,
};

// This fixed function runs in an isolated world. The page and agent provide data
// only. An element behind another control must not receive a coordinate click.
function prepare(this: HTMLElement, action: string, text?: string) {
  if (!this.isConnected || this.matches(':disabled, [aria-disabled="true"]')) return;
  if (this instanceof HTMLInputElement && ['password', 'file'].includes(this.type)) return;
  this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const rect = this.getBoundingClientRect();
  const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
  const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
  const root = this.getRootNode() as Document | ShadowRoot;
  if (!rect.width || !rect.height || !this.contains(root.elementFromPoint(x, y))) return;
  if (action === 'fill' || action === 'press') {
    this.focus({ preventScroll: true });
    if (root.activeElement !== this) return;
  }
  if (action === 'fill') {
    if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
      if (
        this.readOnly ||
        (this instanceof HTMLInputElement &&
          !['text', 'search', 'email', 'tel', 'url', 'number'].includes(this.type))
      )
        return;
      this.select();
    } else if (this.isContentEditable) {
      window.getSelection()?.selectAllChildren(this);
    } else return;
  }
  if (action === 'select') {
    if (!(this instanceof HTMLSelectElement)) return;
    const options = Array.from(this.options).filter(
      (option) => option.label === text && !option.matches(':disabled'),
    );
    if (options.length !== 1 || !options[0]) return;
    this.selectedIndex = options[0].index;
    this.dispatchEvent(new Event('input', { bubbles: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return { x, y };
}

type Send = Electron.Debugger['sendCommand'];

async function interact(contents: WebContents, send: Send, input: Act) {
  const { action, ref, key, text, direction } = input;
  if (action === 'scroll') {
    if (!direction) throw new BrowserControlError('Choose up or down.');
    const { cssVisualViewport: viewport } = await send('Page.getLayoutMetrics');
    await send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: viewport.clientWidth / 2,
      y: viewport.clientHeight / 2,
      deltaX: 0,
      deltaY: Math.round(viewport.clientHeight * 0.8) * (direction === 'up' ? -1 : 1),
    });
    return;
  }
  if (action === 'press' && !key) throw new BrowserControlError('Provide a key.');
  if ((action === 'fill' || action === 'select') && typeof text !== 'string')
    throw new BrowserControlError('Provide text.');
  const target = ref && snapshots.get(contents)?.get(ref);
  if (!target) throw new BrowserControlError(stale);
  const backendNodeId = target.id;
  const { nodes } = await send('Accessibility.getPartialAXTree', {
    backendNodeId,
    fetchRelatives: false,
  });
  if (!nodes[0] || !matches(nodes[0], target)) throw new BrowserControlError(stale);
  const { frameTree } = await send('Page.getFrameTree');
  const { executionContextId } = await send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: 'jian-inspector',
  });
  const { object } = await send('DOM.resolveNode', { backendNodeId, executionContextId });
  const locate = async () => {
    const { result } = await send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: prepare.toString(),
      arguments: [{ value: action }, { value: action === 'select' ? text : '' }],
      returnByValue: true,
    });
    const point = result?.value;
    if (!point)
      throw new BrowserControlError(
        'The control is obscured, protected, unavailable, or incompatible. Inspect the page again.',
      );
    return point;
  };
  const point = await locate();
  if (action === 'click' || action === 'hover') {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    if (action === 'hover') return;
    // Moving the pointer can open a menu or replace the hovered control.
    const afterHover = await locate();
    if (afterHover.x !== point.x || afterHover.y !== point.y) throw new BrowserControlError(stale);
    const click = { ...point, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...click });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...click });
  } else if (action === 'fill' && text) {
    await send('Input.insertText', { text });
  } else if (action === 'press' || action === 'fill') {
    const pressed = action === 'fill' ? 'Backspace' : key;
    if (!pressed) return;
    const stroke = {
      key: pressed === 'Space' ? ' ' : pressed,
      code: pressed,
      windowsVirtualKeyCode: keys[pressed],
    };
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...stroke,
      text: pressed === 'Enter' ? '\r' : pressed === 'Space' ? ' ' : '',
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...stroke });
  }
}

export async function controlPage(
  contents: WebContents,
  command: Exclude<InspectorCommand, { tool: 'browser_open' }>,
  check: () => void,
  signal: AbortSignal,
) {
  const debug = contents.debugger;
  if (debug.isAttached()) throw new BrowserControlError('The browser debugger is busy.');
  debug.attach('1.3');
  const detach = () => {
    if (!contents.isDestroyed() && debug.isAttached()) debug.detach();
  };
  signal.addEventListener('abort', detach, { once: true });
  const send: Send = async (method, params) => {
    check();
    const result = await debug.sendCommand(method, params);
    // A dispatched input can navigate immediately. Verify the document before
    // each further command, without treating a successfully followed link as stale.
    if (command.tool === 'browser_snapshot') check();
    return result;
  };
  try {
    if (command.tool === 'browser_snapshot') {
      const { nodes } = await send('Accessibility.getFullAXTree');
      const { refs, text } = describePage(nodes, command.input);
      snapshots.set(contents, refs);
      return text;
    }
    await interact(contents, send, command.input);
    return 'Input sent. Inspect the page to verify the result.';
  } finally {
    signal.removeEventListener('abort', detach);
    if (!signal.aborted) detach();
  }
}
