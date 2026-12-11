import { expect, it, vi } from 'vitest';
import type { ToolCatalogSession } from '../../../src/core/runtime/tool-catalog.js';
import { QuickJsMcpProgram } from '../../../src/platform/runtime/quickjs-mcp-program.js';

const rows = Array.from({ length: 10_000 }, (_, id) => ({ id, match: id < 25 }));
const source = 'fixtures:rows';
const target = 'fixtures:record';
const entry = (id: string) => ({ id, name: id, description: '', inputSchema: {} });
const catalogWith = (invoke: ToolCatalogSession['invoke']): ToolCatalogSession => ({
  list: async () => [entry(source), entry(target)],
  invoke,
  close: async () => {},
});

it('filters large intermediate data and calls a second MCP tool while returning only the result', async () => {
  const invoke = vi.fn<ToolCatalogSession['invoke']>(async (id, args) => ({
    output: { data: id === source ? rows : args },
  }));
  const result = await new QuickJsMcpProgram().execute(
    {
      tools: [source, target],
      code: `
      const rows = mcp.call("fixtures:rows", {});
      const count = rows.filter(row => row.match).length;
      return mcp.call("fixtures:record", { count });
    `,
    },
    catalogWith(invoke),
  );
  expect(result).toEqual({ output: { result: { count: 25 } } });
  expect(invoke).toHaveBeenCalledWith(
    target,
    { count: 25 },
    expect.objectContaining({ mode: 'program' }),
  );
  expect(JSON.stringify(result)).not.toContain('"id"');
});

it('exposes neither the host nor undeclared tools', async () => {
  const executor = new QuickJsMcpProgram();
  const invoke = vi.fn<ToolCatalogSession['invoke']>();
  const result = await executor.execute(
    {
      tools: [source],
      code: 'return { env: typeof process, shell: typeof require, network: typeof fetch, disk: typeof read, wasm: typeof WebAssembly };',
    },
    catalogWith(invoke),
  );
  expect(result).toMatchObject({
    output: {
      result: {
        env: 'undefined',
        shell: 'undefined',
        network: 'undefined',
        disk: 'undefined',
        wasm: 'undefined',
      },
    },
  });
  const forbidden = await executor.execute(
    { tools: [source], code: 'return mcp.call("fixtures:record", {});' },
    catalogWith(invoke),
  );
  expect(forbidden.isError).toBe(true);
  const absent = await executor.execute(
    { tools: ['other:private'], code: 'return 1;' },
    catalogWith(invoke),
  );
  expect(absent.isError).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
});

it('interrupts an infinite loop and reports external calls if execution later fails', async () => {
  const executor = new QuickJsMcpProgram();
  const invoke = vi.fn<ToolCatalogSession['invoke']>(async () => ({ output: { data: 'OK' } }));
  const loop = await executor.execute(
    { tools: [source], code: 'while (true) {}' },
    catalogWith(invoke),
  );
  expect(loop).toMatchObject({ isError: true });
  expect(invoke).not.toHaveBeenCalled();
  const failed = await executor.execute(
    {
      tools: [target],
      code: 'mcp.call("fixtures:record", {}); throw new Error("Stop after the action.");',
    },
    catalogWith(invoke),
  );
  expect(failed).toMatchObject({ isError: true, affectedTools: [target] });
  expect(invoke).toHaveBeenCalledOnce();
});

it('cancels an outstanding tool request when the turn is stopped', async () => {
  const stop = new AbortController();
  const catalog = catalogWith(async (_id, _args, options) => {
    stop.abort();
    options?.signal.throwIfAborted();
    throw new Error('The program did not pass its signal.');
  });
  await expect(
    new QuickJsMcpProgram().execute(
      {
        tools: [source],
        code: 'return mcp.call("fixtures:rows", {});',
      },
      catalog,
      stop.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
