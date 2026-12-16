import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proxyGatewayRequest } from './gateway-proxy';

test('forwards tenant MCP calls and workspace skills to the selected gateway', async (t) => {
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
  assert.equal((await request('remote', '/v1/mcp/capabilities', 'GET'))?.status, 200);
  assert.equal((await request('remote', '/v1/mcp/servers', 'POST'))?.status, 200);
  assert.equal((await request('remote', '/v1/mcp/oauth', 'POST'))?.status, 200);
  const loginId = '920559ff-590b-472b-969d-5c811d81a5c2';
  assert.equal((await request('remote', `/v1/mcp/oauth/${loginId}/complete`, 'POST'))?.status, 200);
  assert.equal((await request('remote', '/v1/marketplace/catalog', 'POST'))?.status, 404);
  assert.equal((await request('remote', '/v1/groups', 'GET'))?.status, 404);
  assert.equal(
    (await request('local', '/v1/local/mcp/servers/garden-tools', 'DELETE'))?.status,
    200,
  );
  assert.deepEqual(requests, [
    { path: '/v1/workspace/skills', authorization: 'Bearer synthetic-remote', method: 'POST' },
    { path: '/v1/local/mcp/servers', authorization: 'Bearer synthetic-local', method: 'GET' },
    { path: '/v1/mcp/capabilities', authorization: 'Bearer synthetic-remote', method: 'GET' },
    { path: '/v1/mcp/servers', authorization: 'Bearer synthetic-remote', method: 'POST' },
    { path: '/v1/mcp/oauth', authorization: 'Bearer synthetic-remote', method: 'POST' },
    {
      path: `/v1/mcp/oauth/${loginId}/complete`,
      authorization: 'Bearer synthetic-remote',
      method: 'POST',
    },
    {
      path: '/v1/local/mcp/servers/garden-tools',
      authorization: 'Bearer synthetic-local',
      method: 'DELETE',
    },
  ]);
});

test('allows only declared operation methods and preserves streaming and cache probes', async (t) => {
  const forwarded: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    forwarded.push(`${init.method} ${new URL(url).pathname}`);
    return Response.json({});
  });
  const gateways = {
    target: () => ({ address: 'https://gateway.example.com', token: 'synthetic' }),
  };
  const request = (path: string, method: string) =>
    proxyGatewayRequest(new Request(`jian://app/gateways/local${path}`, { method }), gateways);
  const agent = '1262fe88-bfd2-472d-a35e-f80a7f3cee20';
  assert.equal((await request('/health', 'GET'))?.status, 200);
  assert.equal((await request('/health', 'DELETE'))?.status, 405);
  assert.equal((await request('/v1/catalog', 'HEAD'))?.status, 200);
  assert.equal((await request('/v1/events', 'HEAD'))?.status, 405);
  assert.equal((await request('/v1/workspace/skills', 'GET'))?.status, 405);
  assert.equal(
    (await request(`/v1/llm/agents/${agent}/conversations/stream`, 'POST'))?.status,
    200,
  );
  assert.equal((await request('/v1/local/imports/other', 'GET'))?.status, 404);
  assert.equal((await request('/v1/internal/tenants', 'POST'))?.status, 404);
  assert.equal((await request('/v1/local/imports/codex%2fextra', 'GET'))?.status, 404);
  assert.equal((await request('/v1/future-feature', 'GET'))?.status, 404);
  assert.deepEqual(forwarded, [
    'GET /health',
    'HEAD /v1/catalog',
    `POST /v1/llm/agents/${agent}/conversations/stream`,
  ]);
});
