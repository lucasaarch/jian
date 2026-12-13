import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopRoutes } from './desktop-routes.mjs';

test('the desktop policy ignores unmarked operations, even along the same path', () => {
  const document = {
    paths: {
      '/v1/local/example/{source}': {
        get: {
          'x-jian-desktop': 'local',
          parameters: [{ name: 'source', in: 'path', schema: { enum: ['example-source'] } }],
        },
        delete: {},
      },
      '/v1/future': { get: {} },
    },
  };
  assert.deepEqual(desktopRoutes(document), [
    ['GET', ['v1', 'local', 'example', ['^(?:example-source)$']], 'local', null],
  ]);
});

test('generation rejects internal routes, local scope expansion and unbounded parameters', () => {
  for (const path of ['/v1/internal/tenants', '/v1/local/example', '/v1/example/{name}']) {
    const document = { paths: { [path]: { post: { 'x-jian-desktop': 'gateway' } } } };
    assert.throws(() => desktopRoutes(document), /desktop proxy/i);
  }
});
