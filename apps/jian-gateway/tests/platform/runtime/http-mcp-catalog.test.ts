import { afterEach, expect, it, vi } from 'vitest';
import { mcpServerSpec } from '../../../src/platform/config/mcp-config.js';
import { HttpMcpCatalog } from '../../../src/platform/runtime/http-mcp-catalog.js';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn() };
const token = 'fixture-bearer-token';

afterEach(() => vi.unstubAllGlobals());

it('loads MCP tools lazily by tenant, follows pages, and passes only allowed calls to the server', async () => {
  const received: { url: string; method: string; auth: string | null }[] = [];
  const tool = (name: string) => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: { filter: { type: 'string' } } },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      const request = JSON.parse(String(init?.body)) as {
        id?: number;
        method: string;
        params?: Record<string, unknown>;
      };
      received.push({
        url,
        method: request.method,
        auth: new Headers(init?.headers).get('authorization'),
      });
      expect(init?.redirect).toBe('error');
      const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: request.id, result });
      switch (request.method) {
        case 'server/discover':
          return Response.json({
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32601, message: 'Method not found' },
          });
        case 'initialize':
          return reply({
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'demo', version: '1' },
          });
        case 'notifications/initialized':
          return new Response(null, { status: 202 });
        case 'tools/list':
          return request.params?.cursor
            ? reply({ tools: [tool('catalog_rows'), tool('delete_row')] })
            : reply({ tools: [tool('search_rows')], nextCursor: 'next' });
        case 'tools/call':
          if (request.params?.name === 'catalog_rows') return new Response(null, { status: 503 });
          expect(request.params).toMatchObject({
            name: 'search_rows',
            arguments: { filter: 'Demo' },
          });
          return reply({ content: [{ type: 'text', text: `Four rows (MCP echoed ${token})` }] });
        default:
          throw new Error('Unexpected MCP fixture request.');
      }
    }),
  );
  const catalog = new HttpMcpCatalog(
    {
      async listConnections(tenantId) {
        return tenantId === 'tenant-a'
          ? [
              {
                name: 'records',
                url: 'https://records.example/mcp',
                bearerToken: token,
                tools: ['search_rows', 'catalog_rows'],
              },
            ]
          : tenantId === 'tenant-b'
            ? [{ name: 'other', url: 'https://other.example/mcp' }]
            : [];
      },
    },
    logger,
  );
  const session = await catalog.forTenant('tenant-a');
  expect(session).toBeDefined();
  expect(received).toHaveLength(0);
  expect(await catalog.forTenant('tenant-c')).toBeUndefined();
  try {
    expect((await session?.list())?.map(({ id }) => id)).toEqual([
      'records:search_rows',
      'records:catalog_rows',
    ]);
    expect(await session?.invoke('other:search_rows', { filter: 'Demo' })).toMatchObject({
      isError: true,
    });
    expect(await session?.invoke('records:delete_row', { filter: 'Demo' })).toMatchObject({
      isError: true,
    });
    expect(await session?.invoke('records:search_rows', { filter: 'Demo' })).toEqual({
      output: { data: 'Four rows (MCP echoed [REDACTED])' },
      isError: false,
    });
    expect(await session?.invoke('records:catalog_rows', { filter: 'Demo' })).toMatchObject({
      uncertain: true,
    });
    expect(received.filter(({ method }) => method === 'tools/call')).toHaveLength(2);
    expect(new Set(received.map(({ url }) => url))).toEqual(
      new Set(['https://records.example/mcp']),
    );
    expect(new Set(received.map(({ auth }) => auth))).toEqual(new Set([`Bearer ${token}`]));
  } finally {
    await session?.close();
  }
});

it('rejects credentials in MCP URLs and insecure remote endpoints', () => {
  const name = 'records';
  expect(mcpServerSpec.safeParse({ name, url: 'http://127.0.0.1:3001/mcp' }).success).toBe(true);
  for (const url of ['junk', 'http://example.test/mcp', 'https://user:pass@example.test/mcp']) {
    expect(mcpServerSpec.safeParse({ name, url }).success).toBe(false);
  }
});
