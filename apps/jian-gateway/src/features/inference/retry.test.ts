import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APICallError } from 'ai';
import {
  InferenceStreamInterrupted,
  inferenceFailureDetails,
  inferenceRetryDelay,
} from './retry.js';

test('retries interrupted streams and temporary provider responses', () => {
  assert.equal(inferenceRetryDelay(new InferenceStreamInterrupted()), 0);
  assert.equal(inferenceRetryDelay({ type: 'overloaded_error' }), 0);
  assert.equal(inferenceRetryDelay({ code: 'rate_limit_error' }), 0);
});

test('does not retry terminal provider errors and honors retry-after', () => {
  const rejected = new Error('Unauthorized');
  assert.equal(
    inferenceRetryDelay(
      new APICallError({
        message: rejected.message,
        url: 'https://api.example',
        requestBodyValues: {},
        statusCode: 401,
      }),
    ),
    undefined,
  );

  const rateLimited = new APICallError({
    message: 'Rate limited',
    url: 'https://api.example',
    requestBodyValues: {},
    statusCode: 429,
    responseHeaders: { 'retry-after-ms': '2500' },
  });
  assert.equal(inferenceRetryDelay(rateLimited), 2500);
});

test('provider diagnostics redact credentials and bound error text', () => {
  const details = inferenceFailureDetails(
    new Error('Authorization: Bearer sk-12345678901234567890'),
  );

  assert.equal(details.errorName, 'Error');
  assert.doesNotMatch(details.errorMessage, /sk-123/);
  assert.doesNotMatch(details.errorMessage, /Bearer sk-/);
  assert.ok(inferenceFailureDetails(new Error('x'.repeat(1000))).errorMessage.length <= 600);
});
