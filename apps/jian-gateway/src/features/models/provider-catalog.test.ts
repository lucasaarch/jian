import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogHeaders } from './provider-catalog.js';

test('Anthropic subscription catalog uses the versioned OAuth request shape', () => {
  const headers = catalogHeaders('anthropic', 'subscription', 'sk-ant-oat-test-token');

  assert.equal(headers.authorization, 'Bearer sk-ant-oat-test-token');
  assert.equal(headers['anthropic-version'], '2023-06-01');
  assert.equal(headers['anthropic-beta'], 'claude-code-20250219,oauth-2025-04-20');
  assert.equal(headers['x-app'], 'cli');
  assert.equal(headers['user-agent'], 'claude-code/2.1.290 (external, cli)');
  assert.equal(headers['x-api-key'], undefined);
});

test('Anthropic API-key catalogs keep API-key authentication and the version header', () => {
  const headers = catalogHeaders('anthropic', 'api', 'sk-ant-api-test-key');

  assert.equal(headers['x-api-key'], 'sk-ant-api-test-key');
  assert.equal(headers['anthropic-version'], '2023-06-01');
  assert.equal(headers.authorization, undefined);
});
