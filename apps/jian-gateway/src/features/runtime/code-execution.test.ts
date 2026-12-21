import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeToolCode } from './code-execution.js';

test('sandbox discovers and invokes Jian and MCP tools through the bridge', async () => {
  const signal = new AbortController().signal;
  const result = await executeToolCode(
    `
      const found = JSON.parse(await jian.search_tools("memory"));
      const schema = JSON.parse(await jian.describe_tool("read_memories"));
      const memory = JSON.parse(await jian.call("read_memories", { query: "favorite color" }));
      const remote = JSON.parse(await mcp.call("notes:search", { query: "Jian" }));
      console.log({ found: found.tools[0].name, schema: schema.name, memory, remote });
    `,
    signal,
    {
      async searchJianTools(query, offset, limit) {
        assert.deepEqual([query, offset, limit], ['memory', 0, 20]);
        return { tools: [{ name: 'read_memories' }], totalMatches: 1, offset: 0 };
      },
      async describeJianTool(name) {
        assert.equal(name, 'read_memories');
        return { name, inputSchema: { type: 'object' } };
      },
      async callJianTool(name, args) {
        assert.equal(name, 'read_memories');
        assert.deepEqual(args, { query: 'favorite color' });
        return { memories: ['blue'] };
      },
      async callMcp(id, args) {
        assert.equal(id, 'notes:search');
        assert.deepEqual(args, { query: 'Jian' });
        return { matches: 3 };
      },
    },
  );

  assert.deepEqual(result, {
    output:
      '{"found":"read_memories","schema":"read_memories","memory":{"memories":["blue"]},"remote":{"matches":3}}',
    outputBytes: 104,
  });
});

test('sandbox keeps bridge calls concurrent and returns only printed output', async () => {
  const calls: string[] = [];
  const result = await executeToolCode(
    `
      const values = await Promise.all([
        jian.call("read_memories", { query: "one" }),
        jian.call("read_memories", { query: "two" })
      ]);
      console.log(JSON.parse(values[0]).value);
    `,
    new AbortController().signal,
    {
      async searchJianTools() {
        return {};
      },
      async describeJianTool() {
        return {};
      },
      async callMcp() {
        return {};
      },
      async callJianTool(_name, args) {
        calls.push(String(args.query));
        return { value: args.query };
      },
    },
  );

  assert.deepEqual(calls.sort(), ['one', 'two']);
  assert.deepEqual(result, { output: 'one', outputBytes: 3 });
});

test('sandbox disposes rejected promises and preserves the tool error', async () => {
  const bridge = {
    async searchJianTools() {
      return {};
    },
    async describeJianTool() {
      return {};
    },
    async callJianTool() {
      return {};
    },
    async callMcp() {
      return {};
    },
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await executeToolCode('await jian.call("invalid");', signal, bridge), {
    error: 'jian.call received invalid arguments.',
    output: '',
  });
  assert.deepEqual(await executeToolCode('throw new Error("guest failure");', signal, bridge), {
    error: 'guest failure',
    output: '',
  });
});
