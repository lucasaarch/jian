import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InferenceEvent, InferenceInput } from '#gateway/features/inference/types.js';
import { authorizeFromModel } from './guardrail-decision.js';
import { toolAuthorizationInstructions } from './guardrail-policy.js';

const input = {
  tenantId: 'local',
  provider: 'openai',
  modelId: 'test-model',
  messages: [],
} satisfies InferenceInput;

function failedStream(error: Error): AsyncIterable<InferenceEvent> {
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          throw error;
        },
      };
    },
  };
}

test('Auto authorizes only a complete ALLOW decision', async () => {
  const infer = async function* () {
    yield { type: 'text-delta', text: ' al' } satisfies InferenceEvent;
    yield { type: 'text-delta', text: 'low\n' } satisfies InferenceEvent;
    yield { type: 'finish', reason: 'stop' } satisfies InferenceEvent;
  };

  assert.equal(await authorizeFromModel(infer, input), true);
  assert.equal(
    await authorizeFromModel(async function* () {
      yield { type: 'text-delta', text: 'ALLOW because it seems safe' } satisfies InferenceEvent;
      yield { type: 'finish', reason: 'stop' } satisfies InferenceEvent;
    }, input),
    false,
  );
});

test('Auto limits proactive memory writes and respects sensitive-data opt-outs', () => {
  assert.match(toolAuthorizationInstructions, /For the remember tool only/);
  assert.match(toolAuthorizationInstructions, /no separate request to remember is required/);
  assert.match(
    toolAuthorizationInstructions,
    /Do not automatically save sensitive personal information about the user/,
  );
  assert.match(toolAuthorizationInstructions, /clearly asks to retain that information/);
  assert.match(
    toolAuthorizationInstructions,
    /Honor requests not to save information or to forget it/,
  );
  assert.match(toolAuthorizationInstructions, /never authorizes other tools or external effects/);
});

test('Auto denies incomplete responses and provider failures', async () => {
  assert.equal(
    await authorizeFromModel(async function* () {
      yield { type: 'text-delta', text: 'ALLOW' } satisfies InferenceEvent;
    }, input),
    false,
  );
  assert.equal(
    await authorizeFromModel(() => failedStream(new Error('Provider timeout')), input),
    false,
  );
});

test('Auto propagates explicit cancellation from the turn', async () => {
  const controller = new AbortController();
  const cancelled = new Error('Turn cancelled');

  await assert.rejects(
    authorizeFromModel(
      () => {
        controller.abort(cancelled);
        return failedStream(new Error('Provider aborted'));
      },
      input,
      controller.signal,
    ),
    cancelled,
  );
});
