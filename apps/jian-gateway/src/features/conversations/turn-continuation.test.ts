import assert from 'node:assert/strict';
import { test } from 'node:test';
import { continueDraft, skipRepeatedDraft } from './turn-continuation.js';

test('continues a partial assistant answer after the next user message', () => {
  const history = [{ role: 'user' as const, content: 'Explain the change.' }];

  assert.deepEqual(continueDraft(history, 'The change has three parts.'), [
    ...history,
    { role: 'assistant', content: 'The change has three parts.' },
    {
      role: 'user',
      content:
        'Continue your interrupted answer from the exact point where it ends. Return only the continuation, preserving spacing and Markdown. Do not repeat the draft.',
    },
  ]);
  assert.equal(continueDraft(history, ''), history);
});

test('removes a repeated answer across provider chunk boundaries', () => {
  const skip = skipRepeatedDraft('Draft ending');

  assert.equal(skip.push('Draft '), '');
  assert.equal(skip.push('ending and continuation'), ' and continuation');
  assert.equal(skip.finish(), '');
});

test('keeps a new answer without adding the previous draft', () => {
  const skip = skipRepeatedDraft('Draft ending');

  assert.equal(skip.push('New answer'), 'New answer');
  assert.equal(skip.finish(), '');
});
