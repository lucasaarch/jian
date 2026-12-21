import type { WebContents } from 'electron';
import type { InspectorCommand } from '../../shared/browser';
import {
  type AXNode,
  describePage,
  matches,
  matchesTargetNode,
  type Target,
} from './accessibility';

type PageAct = Extract<InspectorCommand, { tool: 'browser_actions' }>['input']['actions'][number];
const snapshots = new WeakMap<WebContents, Map<string, Target>>();
export function forgetSnapshot(contents: WebContents) {
  snapshots.delete(contents);
}

export function rememberSnapshot(contents: WebContents, refs: Map<string, Target>) {
  snapshots.set(contents, refs);
}

export function rememberedTarget(contents: WebContents, ref: string) {
  return snapshots.get(contents)?.get(ref);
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
  const left = Math.max(0, rect.left);
  const right = Math.min(innerWidth, rect.right);
  const top = Math.max(0, rect.top);
  const bottom = Math.min(innerHeight, rect.bottom);
  if (!rect.width || !rect.height || right <= left || bottom <= top) return;
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  const root = this.getRootNode() as Document | ShadowRoot;
  if (!this.contains(root.elementFromPoint(x, y))) return;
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
type FrameTree = { frame: { id: string; parentId?: string }; childFrames?: FrameTree[] };
type SnapshotInput = Extract<InspectorCommand, { tool: 'browser_snapshot' }>['input'];

export function protocolFailureCode(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (/target closed|session (?:with given id )?not found|session detached/.test(message))
    return 'browser-target-closed';
  if (/execution context.*(?:destroyed|not found)|cannot find context/.test(message))
    return 'execution-context-changed';
  if (/no node with given id|could not find object with given id/.test(message))
    return 'dom-node-unavailable';
  if (/timed? out|timeout/.test(message)) return 'protocol-timeout';
  return 'protocol-rejected';
}

function frameParents(tree: FrameTree) {
  const parents = new Map<string, string>();
  const visit = (frame: FrameTree) => {
    for (const child of frame.childFrames ?? []) {
      parents.set(child.frame.id, frame.frame.id);
      visit(child);
    }
  };
  visit(tree);
  return parents;
}

async function describeFrames(send: Send, tree: FrameTree, input: SnapshotInput) {
  const frames: FrameTree[] = [];
  const collect = (frame: FrameTree) => {
    frames.push(frame);
    for (const child of frame.childFrames ?? []) collect(child);
  };
  collect(tree);

  const refs = new Map<string, Target>();
  const parts: string[] = [];
  let length = 0;
  let remainingOffset = input.offset ?? 0;
  for (const [index, frame] of frames.entries()) {
    let nodes: AXNode[];
    try {
      ({ nodes } = await send('Accessibility.getFullAXTree', { frameId: frame.frame.id }));
    } catch (error) {
      if (index === 0) throw error;
      const notice = `Frame ${index + 1}: page controls could not be read.\n`;
      parts.push(notice);
      length += notice.length;
      continue;
    }
    const page = describePage(nodes, { ...input, offset: remainingOffset }, frame.frame.id);
    remainingOffset = Math.max(0, remainingOffset - page.count);
    if (page.text === 'No matching items.') continue;

    const heading = frames.length > 1 ? `Frame ${index + 1}:\n` : '';
    const chunk = heading + page.text;
    const available = Math.max(0, 10_000 - length);
    if (available === 0 || refs.size >= 100) break;
    const visible = chunk.slice(0, available);
    parts.push(visible);
    length += visible.length;
    for (const [ref, target] of page.refs) {
      if (refs.size >= 100 || !visible.includes(ref)) continue;
      refs.set(ref, target);
    }
    if (visible.length < chunk.length) {
      parts.push('\nMore page content is available.');
      break;
    }
  }
  return { refs, text: parts.join('\n').trim() || 'No matching items.' };
}

async function frameViewport(send: Send, frameId: string, contextId?: number) {
  const executionContextId =
    contextId ??
    (await send('Page.createIsolatedWorld', { frameId, worldName: 'jian-inspector' }))
      .executionContextId;
  const { result } = await send('Runtime.evaluate', {
    expression: '({ width: innerWidth, height: innerHeight })',
    contextId: executionContextId,
    returnByValue: true,
  });
  const size = result.value as { width?: number; height?: number } | undefined;
  if (
    !size ||
    typeof size.width !== 'number' ||
    typeof size.height !== 'number' ||
    size.width <= 0 ||
    size.height <= 0
  )
    throw new BrowserControlError('The embedded browser frame is no longer available.');
  return { width: size.width, height: size.height };
}

function roundedPoint(point: { x: number; y: number }) {
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

async function verifyTargetAtPoint(
  send: Send,
  point: { x: number; y: number },
  target: Target,
  frameId: string,
) {
  const hit = await send('DOM.getNodeForLocation', {
    x: point.x,
    y: point.y,
    ignorePointerEventsNone: false,
  });
  if (hit.frameId !== frameId || !hit.backendNodeId)
    throw new BrowserControlError('The page target changed. Inspect the page again.');
  const { nodes } = await send('Accessibility.getPartialAXTree', {
    backendNodeId: hit.backendNodeId,
    fetchRelatives: true,
  });
  if (!nodes.some((node: AXNode) => matchesTargetNode(node, target)))
    throw new BrowserControlError('The page target changed. Inspect the page again.');
}

async function pointInMainFrame(
  send: Send,
  point: { x: number; y: number },
  frameId: string,
  mainFrameId: string,
  parents: Map<string, string>,
  contextId: number,
) {
  if (frameId === mainFrameId) return roundedPoint(point);
  let currentFrameId = frameId;
  let currentPoint = point;
  let viewport = await frameViewport(send, currentFrameId, contextId);
  while (currentFrameId !== mainFrameId) {
    const parentId = parents.get(currentFrameId);
    if (!parentId)
      throw new BrowserControlError('The embedded browser frame is no longer available.');
    const { backendNodeId } = await send('DOM.getFrameOwner', { frameId: currentFrameId });
    const { model } = await send('DOM.getBoxModel', { backendNodeId });
    const quad = model.content as number[] | undefined;
    if (quad?.length !== 8)
      throw new BrowserControlError('The embedded browser frame is no longer visible.');
    const [left, top, right, topRight, bottomRight, bottom, bottomLeft, leftBottom] = quad;
    const u = currentPoint.x / viewport.width;
    const v = currentPoint.y / viewport.height;
    currentPoint = {
      x:
        (left ?? 0) * (1 - u) * (1 - v) +
        (right ?? 0) * u * (1 - v) +
        (bottomRight ?? 0) * u * v +
        (bottomLeft ?? 0) * (1 - u) * v,
      y:
        (top ?? 0) * (1 - u) * (1 - v) +
        (topRight ?? 0) * u * (1 - v) +
        (bottom ?? 0) * u * v +
        (leftBottom ?? 0) * (1 - u) * v,
    };
    currentFrameId = parentId;
    if (currentFrameId !== mainFrameId) viewport = await frameViewport(send, currentFrameId);
  }
  return roundedPoint(currentPoint);
}

function scrollElement(this: HTMLElement, amount: number) {
  let element: HTMLElement | null = this;
  while (element) {
    const style = getComputedStyle(element);
    if (element.scrollHeight > element.clientHeight && /(auto|scroll)/.test(style.overflowY)) {
      const previous = element.scrollTop;
      element.scrollBy({ top: amount, behavior: 'instant' });
      if (element.scrollTop !== previous) return true;
    }
    if (element.parentElement) {
      element = element.parentElement;
    } else {
      const root: Node = element.getRootNode();
      const host: Element | null = root instanceof ShadowRoot ? root.host : null;
      element = host instanceof HTMLElement ? host : (host?.parentElement ?? null);
    }
  }
  const document = this.ownerDocument;
  const root = document.scrollingElement;
  if (!root || root.scrollHeight <= root.clientHeight) return false;
  const previous = root.scrollTop;
  root.scrollBy({ top: amount, behavior: 'instant' });
  return root.scrollTop !== previous;
}

function showAgentCursor(this: HTMLElement, x: number, y: number) {
  this.querySelector(':scope > [data-jian-agent-cursor]')?.remove();
  const marker = this.ownerDocument.createElement('div');
  marker.dataset.jianAgentCursor = 'true';
  marker.setAttribute('aria-hidden', 'true');
  Object.assign(marker.style, {
    position: 'fixed',
    left: `${x}px`,
    top: `${y}px`,
    width: '18px',
    height: '18px',
    transform: 'translate(-50%, -50%)',
    border: '2px solid white',
    borderRadius: '50%',
    background: 'rgba(45, 140, 255, 0.5)',
    boxShadow: '0 0 0 2px rgba(0, 0, 0, 0.8), 0 2px 12px rgba(0, 0, 0, 0.55)',
    pointerEvents: 'none',
    zIndex: '2147483647',
    transition: 'opacity 180ms ease, transform 180ms ease',
  });
  this.append(marker);
  const remove = () => {
    marker.style.opacity = '0';
    marker.style.transform = 'translate(-50%, -50%) scale(1.5)';
    window.setTimeout(() => marker.remove(), 180);
    window.removeEventListener('pointermove', remove, true);
  };
  window.addEventListener('pointermove', remove, { capture: true, once: true });
  window.setTimeout(remove, 900);
}

async function resolveTarget(contents: WebContents, send: Send, ref: string) {
  const target = rememberedTarget(contents, ref);
  if (!target) throw new BrowserControlError(stale);
  try {
    const { nodes } = await send('Accessibility.getPartialAXTree', {
      backendNodeId: target.id,
      fetchRelatives: false,
    });
    if (nodes[0] && matches(nodes[0], target)) return target;
  } catch {
    // A replaced DOM node can disappear before the model uses its ref.
  }
  throw new BrowserControlError(stale);
}

async function showCursor(send: Send, executionContextId: number, point: { x: number; y: number }) {
  try {
    const { result } = await send('Runtime.evaluate', {
      expression: 'document.documentElement',
      contextId: executionContextId,
      returnByValue: false,
    });
    if (!result.objectId) return;
    await send('Runtime.callFunctionOn', {
      objectId: result.objectId,
      functionDeclaration: showAgentCursor.toString(),
      arguments: [{ value: point.x }, { value: point.y }],
      returnByValue: true,
    });
  } catch {
    // A navigation can replace the isolated world after input was sent.
  }
}

async function interact(
  contents: WebContents,
  send: Send,
  input: PageAct,
  fallbackFrameId: string,
  parents: Map<string, string>,
) {
  const { action, ref, key, text, direction } = input;
  if (action === 'scroll' && !ref) {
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
  if (action === 'scroll' && !direction) throw new BrowserControlError('Choose up or down.');
  const target = ref && (await resolveTarget(contents, send, ref));
  if (!target) throw new BrowserControlError(stale);
  const backendNodeId = target.id;
  await send('DOM.describeNode', { backendNodeId });
  const frameId = target.frameId ?? fallbackFrameId;
  const { executionContextId } = await send('Page.createIsolatedWorld', {
    frameId,
    worldName: 'jian-inspector',
  });
  const { object } = await send('DOM.resolveNode', { backendNodeId, executionContextId });
  if (!object.objectId) throw new BrowserControlError(stale);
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
  if (action === 'scroll') {
    const viewport = await frameViewport(send, frameId, executionContextId);
    const amount = Math.round(viewport.height * 0.8) * (direction === 'up' ? -1 : 1);
    const { result } = await send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: scrollElement.toString(),
      arguments: [{ value: amount }],
      returnByValue: true,
    });
    if (!result.value) {
      const localPoint = await locate();
      const point = await pointInMainFrame(
        send,
        localPoint,
        frameId,
        fallbackFrameId,
        parents,
        executionContextId,
      );
      await verifyTargetAtPoint(send, point, target, frameId);
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: point.x,
        y: point.y,
        deltaX: 0,
        deltaY: amount,
      });
    }
    return;
  }
  const localPoint = await locate();
  if (action === 'click' || action === 'hover') {
    const point = await pointInMainFrame(
      send,
      localPoint,
      frameId,
      fallbackFrameId,
      parents,
      executionContextId,
    );
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await verifyTargetAtPoint(send, point, target, frameId);
    if (action === 'hover') {
      await showCursor(send, executionContextId, localPoint);
      return;
    }
    // Moving the pointer can open a menu or replace the hovered control.
    const afterHover = await locate();
    if (afterHover.x !== localPoint.x || afterHover.y !== localPoint.y)
      throw new BrowserControlError(stale);
    await verifyTargetAtPoint(send, point, target, frameId);
    const click = { ...point, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...click });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...click });
    await showCursor(send, executionContextId, localPoint);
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
  settleAfterAction?: () => Promise<void>,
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
    let result: Awaited<ReturnType<Send>>;
    try {
      result = await debug.sendCommand(method, params);
    } catch (error) {
      const failureCode = protocolFailureCode(error);
      console.warn('[inspector-browser] DevTools Protocol command failed.', {
        method,
        failureCode,
      });
      throw new BrowserControlError(`Browser protocol command ${method} failed (${failureCode}).`);
    }
    // A dispatched input can navigate immediately. Verify the document before
    // each further command, without treating a successfully followed link as stale.
    if (command.tool === 'browser_snapshot') check();
    return result;
  };
  try {
    const { frameTree } = await send('Page.getFrameTree');
    if (command.tool === 'browser_snapshot') {
      const { refs, text } = await describeFrames(send, frameTree, command.input);
      rememberSnapshot(contents, refs);
      return text;
    }
    const initialFrame = frameTree.frame.id;
    const parents = frameParents(frameTree);
    const inputs: PageAct[] =
      command.tool === 'browser_actions' ? command.input.actions : [command.input as PageAct];
    let completed = 0;
    let failed: string | undefined;
    let navigated = false;
    for (const input of inputs) {
      const url = contents.getURL();
      try {
        await interact(contents, send, input, initialFrame, parents);
        completed++;
        await settleAfterAction?.();
      } catch (error) {
        if (signal.aborted) throw error;
        if (!completed) throw error;
        failed = error instanceof Error ? error.message : 'The action failed.';
        break;
      }
      if (contents.isLoadingMainFrame() || contents.getURL() !== url) {
        navigated = true;
        break;
      }
    }

    check();
    const { frameTree: currentFrameTree } = await send('Page.getFrameTree');
    const { refs, text } = await describeFrames(send, currentFrameTree, {});
    rememberSnapshot(contents, refs);
    const summary = `Completed ${completed} of ${inputs.length} browser action(s).${navigated ? ' Stopped after navigation.' : ''}`;
    return [summary, failed ? `Stopped after an action failed: ${failed}` : '', text]
      .filter(Boolean)
      .join('\n');
  } finally {
    signal.removeEventListener('abort', detach);
    if (!signal.aborted) detach();
  }
}
