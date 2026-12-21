import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebContents } from 'electron';
import {
  forgetSnapshot,
  protocolFailureCode,
  rememberedTarget,
  rememberSnapshot,
} from './page-control';

test('browser protocol failures expose safe diagnostic categories', () => {
  assert.equal(protocolFailureCode(new Error('Target closed')), 'browser-target-closed');
  assert.equal(
    protocolFailureCode(
      new Error('Execution context was destroyed, most likely because of a navigation.'),
    ),
    'execution-context-changed',
  );
  assert.equal(
    protocolFailureCode(new Error('No node with given id found')),
    'dom-node-unavailable',
  );
  assert.equal(protocolFailureCode(new Error('Request timed out')), 'protocol-timeout');
  assert.equal(protocolFailureCode(new Error('Private page text')), 'protocol-rejected');
});

test('a new snapshot invalidates refs from the previous snapshot', () => {
  const contents = {} as WebContents;
  const oldTarget = { id: 1, role: 'button', name: 'Old button' };
  const newTarget = { id: 2, role: 'button', name: 'New button' };

  rememberSnapshot(contents, new Map([['@old:1', oldTarget]]));
  assert.equal(rememberedTarget(contents, '@old:1'), oldTarget);
  rememberSnapshot(contents, new Map([['@new:1', newTarget]]));
  assert.equal(rememberedTarget(contents, '@old:1'), undefined);
  assert.equal(rememberedTarget(contents, '@new:1'), newTarget);
  forgetSnapshot(contents);
  assert.equal(rememberedTarget(contents, '@new:1'), undefined);
});
