import { randomBytes } from 'node:crypto';
import type { InspectorCommand } from '../../shared/browser';

type SnapshotInput = Extract<InspectorCommand, { tool: 'browser_snapshot' }>['input'];
export type AXNode = {
  nodeId: string;
  backendDOMNodeId?: number;
  frameId?: string;
  ignored?: boolean;
  childIds?: string[];
  role?: { value: string };
  name?: { value: string };
  properties?: Array<{ name: string; value: { value: unknown } }>;
};

const roles = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'listbox',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'treeitem',
  'slider',
  'spinbutton',
  'DisclosureTriangle',
  'togglebutton',
  'date',
  'time',
]);

function property(node: AXNode, name: string) {
  return node.properties?.find((item) => item.name === name)?.value.value;
}

export function actionable(node: AXNode) {
  return (
    !node.ignored &&
    !!node.backendDOMNodeId &&
    !property(node, 'disabled') &&
    (roles.has(node.role?.value ?? '') || property(node, 'focusable') === true)
  );
}

export type Target = { id: number; role: string; name: string; frameId?: string };
export function matches(node: AXNode, target: Target) {
  // Chromium often sets frameId only on each frame's AX root; hit tests enforce it for input.
  return (
    actionable(node) &&
    node.backendDOMNodeId === target.id &&
    node.role?.value === target.role &&
    (node.name?.value ?? '') === target.name
  );
}

export function matchesTargetNode(node: AXNode, target: Target) {
  // Hover can change an accessible name without replacing the control itself.
  return (
    actionable(node) && node.backendDOMNodeId === target.id && node.role?.value === target.role
  );
}

// CDP returns nodes in breadth-first order. Follow the tree so a form label and
// its field stay together. Do not include editable values or raw page markup.
export function describePage(nodes: AXNode[], input: SnapshotInput, defaultFrameId?: string) {
  const index = new Map(nodes.map((node) => [node.nodeId, node]));
  const stack: Array<{ node?: AXNode; frameId?: string }> = nodes.length
    ? [{ node: nodes[0], frameId: defaultFrameId }]
    : [];
  const prefix = `@${randomBytes(5).toString('hex')}:`;
  const refs = new Map<string, Target>();
  const filter = input.filter?.toLowerCase();
  const offset = input.offset ?? 0;
  let count = 0;
  let text = '';
  let lastLabel = '';
  while (stack.length) {
    const entry = stack.pop();
    const node = entry?.node;
    if (!node || !index.delete(node.nodeId)) continue;
    const frameId = node.frameId ?? entry?.frameId ?? defaultFrameId;
    const role = node.role?.value ?? '';
    const editable =
      ['textbox', 'searchbox', 'spinbutton'].includes(role) || property(node, 'editable');
    for (let i = editable ? -1 : (node.childIds?.length ?? 0) - 1; i >= 0; i--) {
      const id = node.childIds?.[i];
      if (id) stack.push({ node: index.get(id), frameId });
    }
    if (node.ignored || role === 'RootWebArea' || role === 'InlineTextBox') continue;
    const active = actionable(node);
    if (input.interactive && !active && role !== 'option') continue;
    const name = node.name?.value ?? '';
    if (!active && (!name || (role === 'StaticText' && lastLabel === name))) continue;
    lastLabel = name;
    const states = ['checked', 'expanded', 'selected', 'disabled', 'required', 'readonly'].flatMap(
      (key) => {
        const value = property(node, key);
        return value === undefined || (value === false && key !== 'expanded')
          ? []
          : [`${key}=${value}`];
      },
    );
    const label = [
      role === 'StaticText' ? '' : role,
      name.replace(/\s+/g, ' ').slice(0, 500),
      ...states,
    ]
      .filter(Boolean)
      .join(' ');
    if (filter && !label.toLowerCase().includes(filter)) continue;
    if (count++ < offset) continue;
    if (text.length + label.length > 10000 || refs.size >= 100) {
      text += `More available with offset ${count - 1}.`;
      break;
    }
    if (active && node.backendDOMNodeId) {
      const ref = prefix + (refs.size + 1);
      refs.set(ref, { id: node.backendDOMNodeId, role, name, frameId });
      text += `${ref} `;
    }
    text += `${label}\n`;
  }
  return { refs, text: text.trim() || 'No matching items.', count };
}
