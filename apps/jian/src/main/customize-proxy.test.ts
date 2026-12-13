import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proxyGatewayRequest } from './gateway-proxy';

test('forwards workspace skills to the selected gateway and keeps MCP management local', async (t) => {
  const requests: { path: string; authorization?: string | null; method?: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({
      path: new URL(url).pathname,
      authorization: new Headers(init.headers).get('authorization'),
      method: init.method,
    });
    return Response.json({});
  });
  const target = (id: string) => ({
    address: 'https://gateway.example.com',
    token: `synthetic-${id}`,
  });
  const request = (id: string, path: string, method: string) =>
    proxyGatewayRequest(new Request(`jian://app/gateways/${id}${path}`, { method }), { target });
  assert.equal((await request('remote', '/v1/workspace/skills', 'POST'))?.status, 200);
  assert.equal((await request('remote', '/v1/local/mcp/servers', 'GET'))?.status, 404);
  assert.equal((await request('local', '/v1/local/mcp/servers', 'GET'))?.status, 200);
  assert.equal(
    (await request('local', '/v1/local/mcp/servers/garden-tools', 'DELETE'))?.status,
    200,
  );
  assert.deepEqual(requests, [
    { path: '/v1/workspace/skills', authorization: 'Bearer synthetic-remote', method: 'POST' },
    { path: '/v1/local/mcp/servers', authorization: 'Bearer synthetic-local', method: 'GET' },
    {
      path: '/v1/local/mcp/servers/garden-tools',
      authorization: 'Bearer synthetic-local',
      method: 'DELETE',
    },
  ]);
});
