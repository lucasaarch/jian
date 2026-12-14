import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { projectRepositoriesQuery, resetProjectRepositories } from './project-repositories';

test('warms once per chat scope and drops all local cached repos on connector changes', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (request: Request) => {
    calls.push(new URL(request.url).pathname);
    return Response.json({
      connected: true,
      incomplete: false,
      hasMore: false,
      repositories: [{ name: 'example/repo', private: true }],
    });
  });

  const client = new QueryClient();
  t.after(() => client.clear());
  const localBasil = projectRepositoriesQuery('local', 'basil');
  const localMaple = projectRepositoriesQuery('local', 'maple');
  const remoteBasil = projectRepositoriesQuery('remote', 'basil');

  // Startup / chat activation fetches the first page. Opening the picker then
  // observes the same in-memory data, not a new gateway request.
  await client.prefetchInfiniteQuery(localBasil);
  const warmed = await client.fetchInfiniteQuery(localBasil);
  assert.equal(warmed.pages[0]?.repositories[0]?.name, 'example/repo');
  assert.deepEqual(calls, ['/gateways/local/v1/projects/github/repositories']);

  assert.equal(client.getQueryData(localMaple.queryKey), undefined);
  assert.equal(client.getQueryData(remoteBasil.queryKey), undefined);
  await client.prefetchInfiniteQuery(localMaple);
  await client.prefetchInfiniteQuery(remoteBasil);
  assert.equal(calls.at(-1), '/gateways/remote/v1/projects/github/repositories');

  await resetProjectRepositories(client, 'local');
  assert.equal(client.getQueryData(localBasil.queryKey), undefined);
  assert.equal(client.getQueryData(localMaple.queryKey), undefined);
  assert.ok(client.getQueryData(remoteBasil.queryKey));
});

test('rejects malformed repository pages even if the gateway returned HTTP 200', async (t) => {
  let body: unknown = [];
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));

  const client = new QueryClient();
  t.after(() => client.clear());
  const query = projectRepositoriesQuery('local', 'maple');

  await assert.rejects(client.fetchInfiniteQuery(query), /Invalid repository list/);
  body = { connected: true, incomplete: false, hasMore: false, repositories: [{ name: 25 }] };
  await assert.rejects(client.fetchInfiniteQuery(query), /Invalid repository list/);
  assert.equal(client.getQueryData(query.queryKey), undefined);
});

test('accepts an explicit disconnect without retrying or restoring the old repositories', async (t) => {
  let connected = true;
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      connected,
      incomplete: false,
      hasMore: false,
      repositories: connected ? [{ name: 'example/repo', private: true }] : [],
    }),
  );
  const client = new QueryClient();
  t.after(() => client.clear());
  const query = projectRepositoriesQuery('local', 'maple');

  await client.fetchInfiniteQuery(query);
  connected = false;
  await resetProjectRepositories(client, 'local');
  const { pages } = await client.fetchInfiniteQuery(query);
  assert.equal(pages[0]?.connected, false);
  assert.deepEqual(pages[0]?.repositories, []);
  assert.equal(fetch.mock.callCount(), 2);
});
