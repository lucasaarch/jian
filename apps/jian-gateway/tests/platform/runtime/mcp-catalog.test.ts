import { afterEach, expect, it, vi } from 'vitest';
import { officialMcpConnection } from '../../../src/core/plugins/official-plugins.js';
import { mcpServerSpec } from '../../../src/platform/config/mcp-config.js';
import { McpCatalog } from '../../../src/platform/runtime/mcp-catalog.js';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn() };
const token = 'fixture-bearer-token';

afterEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllEnvs());

it('runs a local STDIO tool in a subprocess and closes it with the catalog', async () => {
  vi.stubEnv('MCP_FIXTURE_INHERITED', 'available');
  vi.stubEnv('MCP_FIXTURE_UNDECLARED', 'private');
  vi.stubEnv('JIAN_LOCAL_ACCESS_TOKEN', 'fixture-local-secret');
  const program = `
    const { createInterface } = require('node:readline');
    createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      const reply = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
      switch (method) {
        case 'initialize': return reply({ protocolVersion: params.protocolVersion,
          capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
        case 'tools/list': return reply({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] });
        case 'tools/call': return reply({ content: [], structuredContent: {
          pid: process.pid, label: process.argv[1], value: params.arguments.value,
          env: process.env.JIAN_MCP_TEST_VALUE,
          inherited: process.env.MCP_FIXTURE_INHERITED,
          privateEnvPresent: ['MCP_FIXTURE_UNDECLARED', 'MCP_FIXTURE_UNSET', 'JIAN_LOCAL_ACCESS_TOKEN']
            .some((key) => process.env[key] !== undefined),
        } });
        default: console.log(JSON.stringify({ jsonrpc: '2.0', id,
          error: { code: -32601, message: 'Method not found' } }));
      }
    });
  `;
  const connections = {
    async listConnections() {
      return [
        {
          name: 'fixture',
          command: process.execPath,
          // The SDK rejects line breaks in Windows subprocess arguments.
          args: ['-e', program.replaceAll('\n', ' '), 'local'],
          env: { JIAN_MCP_TEST_VALUE: 'example' },
          envVars: ['MCP_FIXTURE_INHERITED', 'MCP_FIXTURE_UNSET', 'JIAN_LOCAL_ACCESS_TOKEN'],
        },
      ];
    },
  };
  const catalog = new McpCatalog(connections, logger, 'local');
  expect(await catalog.forTenant('other-tenant')).toBeUndefined();
  expect(await new McpCatalog(connections, logger, 'cloud').forTenant('local')).toBeUndefined();
  const session = await catalog.forTenant('local');
  if (!session) throw new Error('Expected a local catalog session.');
  let pid: number;
  try {
    expect(await session.list()).toMatchObject([{ id: 'fixture:echo' }]);
    const result = await session.invoke('fixture:echo', { value: 'hello' });
    expect(result).toMatchObject({
      isError: false,
      output: {
        data: {
          pid: expect.any(Number),
          label: 'local',
          value: 'hello',
          env: 'example',
          inherited: 'available',
          privateEnvPresent: false,
        },
      },
    });
    pid = (result.output as { data: { pid: number } }).data.pid;
  } finally {
    await session.close();
  }
  await expect
    .poll(() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        return false;
      }
    })
    .toBe(false);
});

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
  const catalog = new McpCatalog(
    {
      async listConnections(tenantId) {
        if (tenantId === 'local') {
          return [
            officialMcpConnection('github', token, 'github-work'),
            officialMcpConnection('linear', token, 'linear-work'),
            { name: 'custom', url: 'https://other.example/mcp' },
            {
              ...officialMcpConnection('github', token, 'overridden'),
              url: 'https://other.example/mcp',
            },
          ];
        }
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
    'local',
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
  received.length = 0;
  expect(await catalog.listOfficialTools('github', 'linear-work')).toBeUndefined();
  expect(await catalog.listOfficialTools('github', 'custom')).toBeUndefined();
  expect(await catalog.listOfficialTools('github', 'overridden')).toBeUndefined();
  expect(received).toEqual([]);
  expect(await catalog.listOfficialTools('github', 'github-work')).toEqual([
    { name: 'search_rows', description: 'search_rows' },
    { name: 'catalog_rows', description: 'catalog_rows' },
    { name: 'delete_row', description: 'delete_row' },
  ]);
  expect(received.some(({ method }) => method === 'tools/list')).toBe(true);
  expect(received.some(({ method }) => method === 'tools/call')).toBe(false);
  expect(new Set(received.map(({ url }) => url))).toEqual(
    new Set(['https://api.githubcopilot.com/mcp/']),
  );
});

it('rejects credentials in MCP URLs and insecure remote endpoints', () => {
  const name = 'records';
  expect(mcpServerSpec.safeParse({ name, url: 'http://127.0.0.1:3001/mcp' }).success).toBe(true);
  for (const url of ['junk', 'http://example.test/mcp', 'https://user:pass@example.test/mcp']) {
    expect(mcpServerSpec.safeParse({ name, url }).success).toBe(false);
  }
});
