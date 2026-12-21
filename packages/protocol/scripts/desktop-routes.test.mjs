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

test('only explicitly marked artifact preview GETs can serve isolated HTML', () => {
  const document = {
    paths: {
      '/v1/agents/{agentId}/conversations/{conversationId}/artifacts/{artifactId}/versions/{version}/preview':
        {
          get: {
            'x-jian-desktop': 'gateway',
            'x-jian-desktop-media': 'artifact',
            parameters: [
              {
                name: 'agentId',
                in: 'path',
                schema: { pattern: '^[0-9a-fA-F-]{36}$' },
              },
              {
                name: 'conversationId',
                in: 'path',
                schema: { pattern: '^[0-9a-fA-F-]{36}$' },
              },
              {
                name: 'artifactId',
                in: 'path',
                schema: { pattern: '^[0-9a-fA-F-]{36}$' },
              },
              { name: 'version', in: 'path', schema: { pattern: '^[1-9][0-9]{0,8}$' } },
            ],
          },
        },
    },
  };
  assert.equal(desktopRoutes(document).length, 1);
  assert.throws(
    () =>
      desktopRoutes({
        paths: {
          '/v1/preview': {
            post: { 'x-jian-desktop': 'gateway', 'x-jian-desktop-media': 'artifact' },
          },
        },
      }),
    /desktop proxy/i,
  );
});

test('generation rejects internal routes, local scope expansion and unbounded parameters', () => {
  for (const path of ['/v1/internal/tenants', '/v1/local/example', '/v1/example/{name}']) {
    const document = { paths: { [path]: { post: { 'x-jian-desktop': 'gateway' } } } };
    assert.throws(() => desktopRoutes(document), /desktop proxy/i);
  }
});
