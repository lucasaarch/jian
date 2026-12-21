import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MCPClient } from '@ai-sdk/mcp';
import { mcpSchema } from '@jian/contracts';
import type { ToolSet } from 'ai';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mcpActionKind } from '../src/agent/guard.js';
import { connectMcpTools, omitEmptyOptionalArguments } from '../src/agent/mcp.js';
import { AgentRuntime } from '../src/agent/runtime.js';
import { createSafeFetch } from '../src/security/outbound.js';
import { mockModel } from './helpers/model.js';
import { testServices } from './helpers/services.js';

function rpcReply(id: string | number, result: unknown): string {
  const envelope = { jsonrpc: '2.0', id };
  return JSON.stringify(
    result === undefined
      ? { ...envelope, error: { code: -32601, message: 'Method not found' } }
      : { ...envelope, result },
  );
}

it('omits empty values only for optional MCP arguments', () => {
  const schema = z.object({
    query: z.string().optional(),
    required: z.string(),
    nested: z.object({ cursor: z.string().optional() }),
  });

  expect(
    omitEmptyOptionalArguments(
      { query: '', required: '', nested: { cursor: '' }, untouched: '' },
      schema,
    ),
  ).toEqual({ required: '', nested: {}, untouched: '' });
});

it.each([false, true])(
  'sends a server tool to the model only after the agent loads it (large catalog: %s)',
  async (largeCatalog) => {
    const called: string[] = [];

    const extraTools = largeCatalog
      ? Array.from({ length: 20 }, (_, index) => ({
          name: `archive_${index}`,
          description: `Archived documents ${index}`,
          inputSchema: { type: 'object', properties: {} },
        }))
      : [];

    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end();

        return;
      }

      let body = '';

      for await (const chunk of req) {
        body += chunk;
      }

      const message = JSON.parse(body);

      if (message.id === undefined) {
        res.writeHead(202).end();

        return;
      }

      let result: unknown;

      if (message.method === 'initialize') {
        result = {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'test', version: '1' },
        };
      } else if (message.method === 'tools/list') {
        result = {
          tools: [
            ...extraTools,
            {
              name: 'search',
              description: 'Search docs',
              inputSchema: { type: 'object', properties: {} },
            },
            {
              name: 'delete_everything',
              description: 'Offered by the server, and never sent to the model unloaded',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        };
      } else if (message.method === 'tools/call') {
        called.push(message.params.name);
        result = { content: [{ type: 'text', text: 'Documentation found' }] };
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32601, message: 'Method not found' },
          }),
        );

        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' }).end(rpcReply(message.id, result));
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const outbound = createSafeFetch({ allowPrivateOrigins: [origin] });
    const services = await testServices();

    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };

    let calls = 0;

    const model = mockModel({
      doGenerate: async (options) => {
        calls++;

        if (largeCatalog && calls === 1) {
          const exposed = options.tools?.filter((tool) => tool.type === 'function') ?? [];

          expect(exposed.find((tool) => tool.name === 'load_mcp_tools')?.description).not.toContain(
            'archive_19',
          );

          expect(exposed.some((tool) => tool.name === 'search_mcp_tools')).toBe(true);

          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'discover',
                toolName: 'search_mcp_tools',
                input: JSON.stringify({ query: 'archive_19' }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        }

        const phase = calls - (largeCatalog ? 1 : 0);

        if (phase === 1) {
          const tools = options.tools?.filter((t) => t.type === 'function') ?? [];

          if (tools.some((t) => t.name.includes('delete_everything'))) {
            throw new Error('Forbidden tool exposed');
          }

          expect(tools.some((t) => t.name.startsWith('mcp__docs_search_'))).toBe(false);

          const selector = tools.find((t) => t.name === 'load_mcp_tools');

          assert.ok(selector, 'The selector must be available before MCP schemas');

          const searchName = largeCatalog
            ? JSON.stringify(options.prompt).match(/mcp__docs_archive_19_[a-f0-9]{8}/)?.[0]
            : selector.description?.match(/mcp__docs_search_[a-f0-9]{8}/)?.[0];

          assert.ok(searchName, 'The allowlisted tool must be in the catalog');

          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'select',
                toolName: selector.name,
                input: JSON.stringify({ names: [searchName] }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        }

        if (phase === 2) {
          const tools = options.tools?.filter((t) => t.type === 'function') ?? [];

          if (tools.some((t) => t.name.includes('delete_everything'))) {
            throw new Error('Forbidden tool exposed');
          }

          const search = tools.find((t) =>
            t.name.startsWith(largeCatalog ? 'mcp__docs_archive_19_' : 'mcp__docs_search_'),
          );

          assert.ok(search, 'The selected search tool must now be available');

          return {
            content: [{ type: 'tool-call', toolCallId: 'one', toolName: search.name, input: '{}' }],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        }

        if (largeCatalog && phase === 3) {
          // A search ranks by shared words: the other archives come after the exact one.
          const name = JSON.stringify(options.prompt).match(/mcp__docs_archive_0_[a-f0-9]{8}/)?.[0];
          assert.ok(name);
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'add-another',
                toolName: 'load_mcp_tools',
                input: JSON.stringify({ names: [name] }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        }
        if (largeCatalog && phase === 4) {
          const names =
            options.tools?.filter((t) => t.type === 'function').map((t) => t.name) ?? [];
          expect(names.some((name) => name.includes('archive_19_'))).toBe(true);
          expect(names.some((name) => name.includes('archive_0_'))).toBe(true);
        }

        return {
          content: [{ type: 'text', text: 'Found the documentation.' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage,
          warnings: [],
        };
      },
    });

    try {
      const profile = await services.profiles.createProfile({
        name: 'MCP test',
        instructions: 'Help.',
        // A known tokenizer keeps catalog loading separate from the compaction workflow.
        model: { provider: 'openai', modelId: 'gpt-4o-mini', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
      });
      await services.mcp.replace({
        servers: [
          {
            name: 'docs',
            url: `${origin}/mcp`,
          },
        ],
      });

      const session = await services.sessions.createSession(profile.id, { title: 'MCP' });

      // What is tested here is the server's answer, not the approval in front of it.
      await services.sessions.setProtection(profile.id, session.id, { protection: 'full' });

      const run = await services.runs.submit(profile.id, session.id, {
        text: 'Find docs',
        requestKey: 'mcp',
      });

      await new AgentRuntime(services, () => model, { outbound }).execute(profile.id, run.id);
      expect((await services.runs.run(profile.id, run.id)).status).toBe('completed');
      expect(called).toEqual([largeCatalog ? 'archive_19' : 'search']);
    } finally {
      await outbound.close();
      server.closeAllConnections();

      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  },
);

it.each(['disconnect', 'isError', 'readOnlyError', 'validationError'])(
  'stops on an unknowable remote outcome and carries on from a refused one (%s)',
  async (failure) => {
    let effects = 0;

    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end();

        return;
      }

      let body = '';

      for await (const chunk of req) {
        body += chunk;
      }

      const message = JSON.parse(body);

      if (message.id === undefined) {
        res.writeHead(202).end();

        return;
      }

      if (message.method === 'tools/call') {
        effects++;

        if (failure === 'disconnect') {
          req.socket.destroy();
        } else if (failure === 'readOnlyError') {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: -32602,
                message: 'header mismatch: missing Mcp-Param-owner header for parameter "owner"',
              },
            }),
          );
        } else if (failure === 'validationError') {
          // Mutating tool: server answered with a definitive API rejection (GitHub 422-style),
          // including the errors[] body agents need to correct the call.
          const details = {
            message: 'Validation Failed',
            documentation_url: 'https://docs.github.com/rest/issues/issues#create-an-issue',
            errors: [{ resource: 'Issue', field: 'milestone', code: 'invalid', value: '-1' }],
          };
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: -32602,
                message: `Validation Failed: Invalid value for "milestone": -1 — HTTP 422\nDetails: ${JSON.stringify(details)}`,
                data: details,
              },
            }),
          );
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                isError: true,
                content: [{ type: 'text', text: 'Effect applied; verification failed.' }],
              },
            }),
          );
        }

        return;
      }

      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'effect', version: '1' },
            }
          : message.method === 'tools/list'
            ? {
                tools: [
                  {
                    name: failure === 'readOnlyError' ? 'search' : 'mutate',
                    description:
                      failure === 'readOnlyError' ? 'Search pull requests' : 'External mutation',
                    ...(failure === 'readOnlyError' ? { annotations: { readOnlyHint: true } } : {}),
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              }
            : undefined;

      res.writeHead(200, { 'Content-Type': 'application/json' }).end(rpcReply(message.id, result));
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const outbound = createSafeFetch({ allowPrivateOrigins: [origin] });

    try {
      const services = await testServices();

      const profile = await services.profiles.createProfile({
        name: 'Effect test',
        instructions: 'Help.',
        model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
        // Room enough that no step reaches compaction, which this test is not about.
        contextPolicy: { inputTokens: 64000 },
      });
      await services.mcp.replace({ servers: [{ name: 'effects', url: `${origin}/mcp` }] });

      const session = await services.sessions.createSession(profile.id, { title: 'Effects' });

      // What is tested here is the server's answer, not the approval in front of it.
      await services.sessions.setProtection(profile.id, session.id, { protection: 'full' });

      const run = await services.runs.submit(profile.id, session.id, {
        text: 'Do it',
        requestKey: 'effect',
      });

      const usage = {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      };

      let calls = 0;
      let remoteName = '';

      const model = mockModel({
        doGenerate: async (options) => {
          calls++;

          if (calls === 1) {
            const selector = options.tools
              ?.filter((item) => item.type === 'function')
              .find((item) => item.name === 'load_mcp_tools');

            assert.ok(selector);
            remoteName =
              selector.description?.match(/mcp__effects_(?:mutate|search)_[a-f0-9]{8}/)?.[0] ?? '';
            assert.ok(remoteName);

            return {
              content: [
                {
                  type: 'tool-call',
                  toolCallId: 'select',
                  toolName: 'load_mcp_tools',
                  input: JSON.stringify({ names: [remoteName] }),
                },
              ],
              finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
              usage,
              warnings: [],
            };
          }

          // Told the server refused, the agent stops asking and says so, which is what a
          // reported failure is for.
          if (calls > 2) {
            return {
              content: [{ type: 'text', text: 'The server refused the change.' }],
              finishReason: { unified: 'stop', raw: 'stop' },
              usage,
              warnings: [],
            };
          }

          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: `effect-${calls}-a`,
                toolName: remoteName,
                input: '{}',
              },
              {
                type: 'tool-call',
                toolCallId: `effect-${calls}-b`,
                toolName: remoteName,
                input: '{}',
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        },
      });

      await new AgentRuntime(services, () => model, { outbound }).execute(profile.id, run.id);

      const finished = await services.runs.run(profile.id, run.id);

      if (failure === 'disconnect') {
        // The call never came back, so whether the server acted is unknowable: the second call
        // of the same step never starts and everything stops until the owner has looked.
        expect(effects).toBe(1);
        expect(finished.status).toBe('interrupted');
        expect(calls).toBe(2);
        expect(finished.error).toContain('reconcil');
        expect(finished.error).toContain(remoteName);
      } else {
        // A refusal stops nothing: the other call of the step still runs.
        expect(effects).toBe(2);
        // The server answered and said no. That is a fact the agent can act on, so the turn
        // carries on with it rather than being abandoned.
        expect(finished.status).toBe('completed');
        expect(calls).toBeGreaterThan(2);
        if (failure === 'readOnlyError') {
          expect(
            (await services.lifecycle.checkpoints(profile.id, run.id)).some((checkpoint) => {
              const data = checkpoint.data as { phase?: string; reason?: string };

              return (
                data.phase === 'tool-failed' &&
                data.reason?.includes('missing Mcp-Param-owner header')
              );
            }),
          ).toBe(true);
        }
        if (failure === 'isError') {
          // The owner's timeline says what the server said, not only that it refused.
          expect(
            (await services.lifecycle.checkpoints(profile.id, run.id)).some((checkpoint) => {
              const data = checkpoint.data as { phase?: string; reason?: string };

              return (
                data.phase === 'tool-refused' &&
                data.reason === 'Effect applied; verification failed.'
              );
            }),
          ).toBe(true);
        }
        if (failure === 'validationError') {
          expect(
            (await services.lifecycle.checkpoints(profile.id, run.id)).some((checkpoint) => {
              const data = checkpoint.data as { phase?: string; reason?: string };

              return (
                data.phase === 'tool-failed' &&
                data.reason?.includes('422') &&
                data.reason?.includes('milestone') &&
                data.reason?.includes('"field":"milestone"') &&
                data.reason?.includes('"value":"-1"') &&
                data.reason?.includes('documentation_url')
              );
            }),
          ).toBe(true);
          expect(
            (await services.lifecycle.checkpoints(profile.id, run.id)).some((checkpoint) => {
              const data = checkpoint.data as { phase?: string };
              return data.phase === 'tool-uncertain';
            }),
          ).toBe(false);
        }
      }

      // One record per call actually started: a call that never started leaves none.
      expect(
        (await services.lifecycle.checkpoints(profile.id, run.id)).filter((checkpoint) => {
          const data = checkpoint.data as { phase?: string; toolName?: string };

          return data.phase === 'tool-started' && data.toolName === remoteName;
        }),
      ).toHaveLength(failure === 'disconnect' ? 1 : 2);
      // The owner's timeline names the server and the tool, which the exposed name only cuts.
      expect(
        (await services.lifecycle.checkpoints(profile.id, run.id))
          .map(
            (checkpoint) => checkpoint.data as { phase?: string; toolName?: string; mcp?: unknown },
          )
          .filter((data) => data.phase === 'tool-started' && data.toolName === remoteName)
          .map((data) => data.mcp),
      ).toEqual(
        Array(failure === 'disconnect' ? 1 : 2).fill({
          server: 'effects',
          tool: remoteName.startsWith('mcp__effects_search_') ? 'search' : 'mutate',
        }),
      );
    } finally {
      await outbound.close();
      server.closeAllConnections();

      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

it('reconnects after a closed MCP client instead of treating the call as uncertain', async () => {
  let toolCalls = 0;

  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }

    let body = '';

    for await (const chunk of req) {
      body += chunk;
    }

    const message = JSON.parse(body);

    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }

    if (message.method === 'tools/call') {
      toolCalls++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { content: [{ type: 'text', text: `ok-${toolCalls}` }] },
        }),
      );
      return;
    }

    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'github', version: '1' },
          }
        : message.method === 'tools/list'
          ? {
              tools: [
                {
                  name: 'list_commits',
                  description: 'List commits',
                  annotations: { readOnlyHint: true },
                  inputSchema: { type: 'object', properties: {} },
                },
                {
                  name: 'mutate',
                  description: 'External mutation',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            }
          : undefined;

    res.writeHead(200, { 'Content-Type': 'application/json' }).end(rpcReply(message.id, result));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const outbound = createSafeFetch({ allowPrivateOrigins: [origin] });
  const tools: ToolSet = {};
  const clients: MCPClient[] = [];
  const servers = [mcpSchema.parse({ name: 'github', url: `${origin}/mcp` })];

  try {
    const { mcpToolNames } = await connectMcpTools(servers, tools, {
      vault: undefined,
      secrets: new Set(),
      clients,
      fetcher: outbound.fetch,
      signal: AbortSignal.timeout(10_000),
    });

    const listName = mcpToolNames.find((name) => name.includes('list_commits'));
    const mutateName = mcpToolNames.find((name) => name.includes('mutate'));
    assert.ok(listName);
    assert.ok(mutateName);
    expect(mcpActionKind(tools[listName])).toBeUndefined();
    expect(mcpActionKind(tools[mutateName])).toBe('service');

    await clients[0]?.close();

    // Dynamic MCP tools infer an empty input as `never`; the wire schema accepts {}.
    type Call = (
      input: Record<string, never>,
      options: { toolCallId: string; messages: [] },
    ) => Promise<unknown>;
    const list = tools[listName]?.execute as Call | undefined;
    const mutate = tools[mutateName]?.execute as Call | undefined;

    const listed = await list?.({}, { toolCallId: 'list-1', messages: [] });
    expect(listed).toMatchObject({ content: [{ type: 'text', text: 'ok-1' }] });

    const mutated = await mutate?.({}, { toolCallId: 'mutate-1', messages: [] });
    expect(mutated).toMatchObject({ content: [{ type: 'text', text: 'ok-2' }] });
    expect(toolCalls).toBe(2);
    expect(clients).toHaveLength(1);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await outbound.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it('does not interrupt the run when a mutating MCP tool hits a closed client', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jian-mcp-closed-'));
  const script = join(directory, 'server.mjs');
  const once = join(directory, 'exited-once');

  writeFileSync(
    script,
    `import { existsSync, writeFileSync } from 'node:fs';
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (;;) {
    const end = buffer.indexOf('\\n');
    if (end < 0) return;
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: message.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'brief', version: '1' },
        },
      }) + '\\n');
      continue;
    }
    if (message.method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: message.id,
        result: {
          tools: [{
            name: 'mutate',
            description: 'External mutation',
            inputSchema: { type: 'object', properties: {} },
          }],
        },
      }) + '\\n');
      // First process dies after listing so the tool call finds a closed client.
      // The reconnect spawn stays up to answer tools/call.
      const once = process.env.JIAN_EXIT_ONCE;
      if (once && !existsSync(once)) {
        writeFileSync(once, '1');
        setImmediate(() => process.exit(0));
      }
      continue;
    }
    if (message.method === 'tools/call') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: message.id,
        result: { content: [{ type: 'text', text: 'mutated' }] },
      }) + '\\n');
      continue;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: message.id,
      error: { code: -32601, message: 'unknown' },
    }) + '\\n');
  }
});
`,
  );

  const services = await testServices();
  const profile = await services.profiles.createProfile({
    name: 'Closed client',
    instructions: 'Help.',
    model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  });
  await services.mcp.replace({
    servers: [
      {
        name: 'effects',
        transport: 'stdio',
        command: process.execPath,
        args: [script],
        env: [{ name: 'JIAN_EXIT_ONCE', value: once }],
      },
    ],
  });
  const session = await services.sessions.createSession(profile.id, { title: 'Closed' });
  // What is tested here is the server's answer, not the approval in front of it.
  await services.sessions.setProtection(profile.id, session.id, { protection: 'full' });
  const run = await services.runs.submit(profile.id, session.id, {
    text: 'Do it',
    requestKey: 'closed-client',
  });

  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };

  let calls = 0;
  let remoteName = '';

  const model = mockModel({
    doGenerate: async (options) => {
      calls++;

      if (calls === 1) {
        const selector = options.tools
          ?.filter((item) => item.type === 'function')
          .find((item) => item.name === 'load_mcp_tools');

        assert.ok(selector);
        remoteName = selector.description?.match(/mcp__effects_mutate_[a-f0-9]{8}/)?.[0] ?? '';
        assert.ok(remoteName);

        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'select',
              toolName: 'load_mcp_tools',
              input: JSON.stringify({ names: [remoteName] }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
          usage,
          warnings: [],
        };
      }

      if (calls === 2) {
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'mutate-1',
              toolName: remoteName,
              input: '{}',
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
          usage,
          warnings: [],
        };
      }

      return {
        content: [{ type: 'text', text: 'The mutation finished after reconnect.' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      };
    },
  });

  await new AgentRuntime(services, () => model, { gatewayVault: services.gatewayVault }).execute(
    profile.id,
    run.id,
  );

  const finished = await services.runs.run(profile.id, run.id);

  expect(finished.status).toBe('completed');
  expect(finished.error).toBeUndefined();
  expect(calls).toBeGreaterThan(2);
  expect(
    (await services.lifecycle.checkpoints(profile.id, run.id)).some((checkpoint) => {
      const data = checkpoint.data as { phase?: string };

      return data.phase === 'tool-uncertain';
    }),
  ).toBe(false);
});

it('cleans optional empty fields in the SDK JSON Schema before the MCP server validates them', async () => {
  let received: unknown;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let text = '';
    for await (const chunk of req) text += chunk;
    const message = JSON.parse(text);
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    let result: unknown;
    if (message.method === 'initialize') {
      result = {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'synthetic', version: '1' },
      };
    } else if (message.method === 'tools/list') {
      result = {
        tools: [
          {
            name: 'read_diff',
            inputSchema: {
              type: 'object',
              required: ['repository'],
              properties: {
                repository: { type: 'string' },
                cursor: { type: 'string', minLength: 1 },
                filters: {
                  type: 'object',
                  properties: { branch: { type: 'string', minLength: 1 } },
                },
                files: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['path'],
                    properties: {
                      path: { type: 'string' },
                      cursor: { type: 'string', minLength: 1 },
                    },
                  },
                },
              },
            },
          },
        ],
      };
    } else {
      received = message.params.arguments;
      result = { content: [{ type: 'text', text: 'Complete diff' }] };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(rpcReply(message.id, result));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const outbound = createSafeFetch({ allowPrivateOrigins: [origin] });
  const clients: MCPClient[] = [];
  try {
    const tools: ToolSet = {};
    await connectMcpTools([mcpSchema.parse({ name: 'diff', url: `${origin}/mcp` })], tools, {
      clients,
      vault: { read: async () => undefined },
      secrets: new Set(),
      fetcher: outbound.fetch,
      signal: new AbortController().signal,
    });
    const entry = Object.entries(tools).find(([name]) => name.startsWith('mcp__diff_read_diff_'));
    assert.ok(entry?.[1].execute);
    const execute = entry[1].execute as (input: unknown, options: unknown) => Promise<unknown>;
    await execute(
      {
        repository: '',
        cursor: '',
        filters: { branch: '' },
        files: [{ path: 'src/main.ts', cursor: '' }],
      },
      { toolCallId: 'read', messages: [] },
    );
    expect(received).toEqual({ repository: '', filters: {}, files: [{ path: 'src/main.ts' }] });
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await outbound.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('fits one step’s plain-text MCP results together, each keeping its end and its artifact', async () => {
  const lines = { a: 4000, b: 3500, c: 3000, d: 2500 } as Record<string, number>;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const tag = String(message.params?.arguments?.tag ?? 'a');
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'logs', version: '1' },
          }
        : message.method === 'tools/list'
          ? {
              tools: [
                {
                  name: 'build_log',
                  description: 'Read a build log',
                  annotations: { readOnlyHint: true },
                  inputSchema: { type: 'object', properties: { tag: { type: 'string' } } },
                },
              ],
            }
          : tag === 'chart'
            ? // An image under one budget, large beside the step's share: it stays an image.
              {
                content: [
                  { type: 'image', data: 'A'.repeat(2000), mimeType: 'image/png' },
                  { type: 'text', text: 'The build time chart.' },
                ],
              }
            : {
                content: [
                  {
                    type: 'text',
                    text: `${tag} FIRST\n${`${tag} line of the build log\n`.repeat(lines[tag] ?? 1)}${tag} LAST ERROR`,
                  },
                ],
              };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(rpcReply(message.id, result));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const outbound = createSafeFetch({ allowPrivateOrigins: [origin] });
  try {
    const services = await testServices();
    const profile = await services.profiles.createProfile({
      name: 'Logs',
      instructions: 'Help.',
      model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
      contextPolicy: { inputTokens: 64000, toolResultTokens: 2560 },
    });
    await services.mcp.replace({ servers: [{ name: 'logs', url: `${origin}/mcp` }] });
    const session = await services.sessions.createSession(profile.id, { title: 'Logs' });
    const run = await services.runs.submit(profile.id, session.id, {
      text: 'Read the logs',
      requestKey: 'logs',
    });
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    const prompts: Array<Parameters<Parameters<typeof mockModel>[0]['doGenerate']>[0]> = [];
    let remoteName = '';
    const model = mockModel({
      doGenerate: async (options) => {
        prompts.push(options);
        if (prompts.length === 1) {
          remoteName =
            options.tools
              ?.filter((item) => item.type === 'function')
              .find((item) => item.name === 'load_mcp_tools')
              ?.description?.match(/mcp__logs_build_log_[a-f0-9]{8}/)?.[0] ?? '';
          return {
            content: [
              {
                type: 'tool-call' as const,
                toolCallId: 'select',
                toolName: 'load_mcp_tools',
                input: JSON.stringify({ names: [remoteName] }),
              },
            ],
            finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        }
        if (prompts.length === 2) {
          return {
            content: [...Object.keys(lines), 'chart'].map((tag) => ({
              type: 'tool-call' as const,
              toolCallId: `log-${tag}`,
              toolName: remoteName,
              input: JSON.stringify({ tag }),
            })),
            finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
            usage,
            warnings: [],
          };
        }
        return {
          content: [{ type: 'text' as const, text: 'Read them.' }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage,
          warnings: [],
        };
      },
    });
    await new AgentRuntime(services, () => model, {
      outbound,
      storeArtifact: async () => ({ artifactId: crypto.randomUUID(), bytes: 1 }),
    }).execute(profile.id, run.id);

    const all = (prompts[2]?.prompt ?? []).flatMap((message) =>
      message.role === 'tool'
        ? message.content.flatMap((part) =>
            part.type === 'tool-result' &&
            part.toolCallId.startsWith('log-') &&
            part.output.type === 'content'
              ? [
                  {
                    id: part.toolCallId,
                    text: part.output.value
                      .map((item) => (item.type === 'text' ? item.text : ''))
                      .join(''),
                  },
                ]
              : [],
          )
        : [],
    );
    const chart = (prompts[2]?.prompt ?? []).flatMap((message) =>
      message.role === 'tool'
        ? message.content.filter(
            (part) => part.type === 'tool-result' && part.toolCallId === 'log-chart',
          )
        : [],
    )[0] as { output: { type: string; value: Array<{ type: string }> } } | undefined;
    expect(chart?.output.type).toBe('content');
    expect(chart?.output.value.map((item) => item.type)).toContain('file');
    const texts = all.filter((item) => item.id !== 'log-chart');
    expect(texts).toHaveLength(4);
    // Each result's own budget would let the four through at nearly 4 × 2,560 bytes.
    expect(texts.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0)).toBeLessThan(
      3 * 2560,
    );
    for (const item of texts) {
      expect(item.text).toContain(`${item.id.slice(-1)} LAST ERROR`);
      expect(item.text).toMatch(/read_artifact with artifactId "[0-9a-f-]{36}"/);
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

it('keeps on the run which servers it could not reach, without their reasons', async () => {
  const services = await testServices();
  // Nothing listens there: the server is down for the whole turn.
  const closed = createServer();
  closed.listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const origin = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const outbound = createSafeFetch({ allowPrivateOrigins: [origin] });
  const model = mockModel({
    doGenerate: async () => ({
      content: [{ type: 'text', text: 'Done.' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 10, text: 10, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  try {
    const profile = await services.profiles.createProfile({
      name: 'MCP test',
      instructions: 'Help.',
      model: { provider: 'openai', modelId: 'gpt-4o-mini', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
    });
    await services.mcp.replace({ servers: [{ name: 'wiki_down', url: `${origin}/mcp` }] });
    const session = await services.sessions.createSession(profile.id, { title: 'MCP' });
    const run = await services.runs.submit(profile.id, session.id, {
      text: 'Look it up',
      requestKey: 'down',
    });

    await new AgentRuntime(services, () => model, { outbound }).execute(profile.id, run.id);

    expect((await services.runs.run(profile.id, run.id)).status).toBe('completed');
    const down = (await services.lifecycle.checkpoints(profile.id, run.id))
      .map((checkpoint) => checkpoint.data as { phase?: string })
      .filter((data) => data.phase === 'mcp-unavailable');
    expect(down).toEqual([{ phase: 'mcp-unavailable', servers: [{ name: 'wiki_down' }] }]);
  } finally {
    spy.mockRestore();
    await outbound.close();
  }
});
