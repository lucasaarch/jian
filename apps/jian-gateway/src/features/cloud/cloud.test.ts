import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { cloudRequest, JianCloudError } from './cloud.js';

test('cloud operations preserve catalog and GitHub rejection errors', async (context) => {
  const responses = [
    Response.json({ error: 'github_operation_not_allowed' }, { status: 400 }),
    Response.json(
      {
        error: 'github_request_rejected: Validation Failed; requested user is not a collaborator.',
      },
      { status: 400 },
    ),
    Response.json(
      { error: 'github_permission_denied: Resource not accessible by integration' },
      { status: 403 },
    ),
  ];
  context.mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    assert.ok(response);
    return response;
  });

  const expected = [
    [400, 'github_operation_not_allowed'],
    [400, 'github_request_rejected: Validation Failed; requested user is not a collaborator.'],
    [403, 'github_permission_denied: Resource not accessible by integration'],
  ] as const;
  for (const [status, message] of expected) {
    await assert.rejects(
      cloudRequest('tenant', 'github', '/connections/test/operations', z.unknown(), {
        method: 'POST',
        accessToken: 'cloud-access',
        body: {},
      }),
      (error: unknown) => {
        assert.ok(error instanceof JianCloudError);
        assert.equal(error.status, status);
        assert.equal(error.message, message);
        return true;
      },
    );
  }
});
