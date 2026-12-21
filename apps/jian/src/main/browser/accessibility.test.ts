import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AXNode, describePage, matches, matchesTargetNode } from './accessibility';
import { validControl } from './browser-control';

const control: AXNode = {
  nodeId: 'save',
  backendDOMNodeId: 12,
  role: { value: 'button' },
  name: { value: 'Save' },
};
const page: AXNode[] = [
  { nodeId: 'root', role: { value: 'RootWebArea' }, childIds: ['title', 'city', 'save'] },
  control,
  { nodeId: 'title', role: { value: 'heading' }, name: { value: 'Delivery' } },
  {
    nodeId: 'city',
    backendDOMNodeId: 15,
    role: { value: 'textbox' },
    name: { value: 'City' },
    childIds: ['value'],
  },
  { nodeId: 'value', role: { value: 'StaticText' }, name: { value: 'Private draft' } },
];

test('page snapshots keep reading order and skip editable contents, including their text descendants', () => {
  const { text, refs } = describePage(page, {});
  assert.match(text, /heading Delivery\n@\w+:1 textbox City\n@\w+:2 button Save/);
  assert.doesNotMatch(text, /Private draft/);
  assert.equal(refs.size, 2);
  assert.equal(describePage(page, { interactive: true, filter: 'SAVE' }).refs.size, 1);
});

test('refs expire across snapshots, replacement nodes, renamed controls and disabled states', () => {
  const first = describePage(page, { filter: 'save' });
  const [ref, target] = Array.from(first.refs)[0] ?? [];
  assert.ok(ref && target);
  assert.equal(describePage(page, {}).refs.has(ref), false);
  assert.ok(matches(control, target));
  assert.ok(!matches({ ...control, backendDOMNodeId: 40 }, target));
  assert.ok(!matches({ ...control, name: { value: 'Delete' } }, target));
  assert.ok(
    !matches({ ...control, properties: [{ name: 'disabled', value: { value: true } }] }, target),
  );
});

test('hover may rename a control without changing its target identity', () => {
  const first = describePage(page, { filter: 'save' });
  const target = Array.from(first.refs.values())[0];
  assert.ok(target);
  assert.ok(matchesTargetNode({ ...control, name: { value: 'Save changes' } }, target));
  assert.ok(!matchesTargetNode({ ...control, backendDOMNodeId: 40 }, target));
  assert.ok(!matchesTargetNode({ ...control, role: { value: 'link' } }, target));
  assert.ok(
    !matchesTargetNode(
      { ...control, properties: [{ name: 'disabled', value: { value: true } }] },
      target,
    ),
  );
});

test('large accessibility trees can be paged without skipping the first omitted control', () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    ...control,
    nodeId: String(i),
    backendDOMNodeId: i + 1,
    name: { value: `Item ${i}` },
  }));
  const tree = [{ nodeId: 'root', childIds: rows.map((row) => row.nodeId) }, ...rows];
  assert.match(describePage(tree, {}).text, /offset 100/);
  assert.match(describePage(tree, { offset: 100 }).text, /button Item 100/);
});

test('remote input cannot invoke browser chrome, arbitrary code, or unrestricted keyboard input', () => {
  for (const command of [
    { tool: 'open-external', input: {} },
    { tool: 'browser_act', input: { action: 'clear', data: 'cookies' } },
    { tool: 'browser_act', input: { action: 'evaluate', text: 'example()' } },
    { tool: 'browser_act', input: { action: 'press', key: 'Control+Q' } },
    { tool: 'browser_open', input: { address: 123 } },
  ])
    assert.equal(validControl(command), false);
});
