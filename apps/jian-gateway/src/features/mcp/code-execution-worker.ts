/** Untrusted MCP orchestration runtime; only the parent-thread MCP bridge is exposed. */
import { parentPort } from 'node:worker_threads';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSRuntime } from 'quickjs-emscripten';
import { getQuickJS } from 'quickjs-emscripten';

const maxOutputBytes = 24_000;
const cpuBudgetMs = 10_000;
const memoryLimitBytes = 64 * 1024 * 1024;

type Message =
  | { type: 'execute'; code: string }
  | { type: 'mcp-result'; requestId: number; result: unknown };

const parent = parentPort;
if (!parent) throw new Error('MCP code worker requires a parent thread.');
const port = parent;

let context: QuickJSContext | undefined;
let runtime: QuickJSRuntime | undefined;
let nextRequestId = 1;
const pendingMcpCalls = new Map<number, QuickJSDeferredPromise>();
const pendingSettlements = new Set<Promise<void>>();

function json(value: unknown) {
  return JSON.stringify(value, (_, item: unknown) =>
    typeof item === 'bigint' ? item.toString() : item,
  );
}

function appendOutput(lines: string[], value: unknown) {
  const serialized = typeof value === 'string' ? value : (json(value) ?? String(value));
  const current = Buffer.byteLength(lines.join('\n'));
  const remaining = maxOutputBytes - current - (lines.length ? 1 : 0);
  if (remaining <= 0) return { truncated: true };
  const line = Buffer.from(serialized).subarray(0, remaining).toString();
  lines.push(line);
  return { truncated: Buffer.byteLength(line) < Buffer.byteLength(serialized) };
}

async function execute(code: string) {
  const quickJs = await getQuickJS();
  runtime = quickJs.newRuntime({ memoryLimitBytes, maxStackSizeBytes: 2 * 1024 * 1024 });
  context = runtime.newContext();
  const logs: string[] = [];
  let outputTruncated = false;
  let remainingCpuMs = cpuBudgetMs;
  let executionDeadline = Date.now() + remainingCpuMs;
  runtime.setInterruptHandler(() => Date.now() >= executionDeadline);

  function runGuest<T>(operation: () => T) {
    const startedAt = Date.now();
    executionDeadline = startedAt + remainingCpuMs;
    try {
      return operation();
    } finally {
      remainingCpuMs = Math.max(0, remainingCpuMs - (Date.now() - startedAt));
    }
  }

  function runPendingJobs() {
    const result = runGuest(() => runtime?.executePendingJobs());
    if (!result) return;
    if (result.error) {
      const messageHandle = result.error.context.getProp(result.error, 'message');
      const message = result.error.context.getString(messageHandle);
      messageHandle.dispose();
      result.dispose();
      throw new Error(
        remainingCpuMs === 0
          ? 'MCP code exceeded the 10 second CPU execution budget.'
          : message || 'MCP code could not process pending work.',
      );
    }
    result.dispose();
    if (remainingCpuMs === 0)
      throw new Error('MCP code exceeded the 10 second CPU execution budget.');
  }

  const mcpCall = context.newFunction('call', (idHandle, argsHandle) => {
    const id = context?.getString(idHandle) ?? '';
    const args = context?.dump(argsHandle);
    if (!id || !args || typeof args !== 'object' || Array.isArray(args)) {
      const deferred = context?.newPromise();
      if (!deferred || !context) return context?.undefined;
      const error = context.newError('mcp.call expects a tool ID and an object of arguments.');
      deferred.reject(error);
      error.dispose();
      return deferred.handle;
    }

    const requestId = nextRequestId++;
    const deferred = context?.newPromise();
    if (!deferred || !context) return context?.undefined;
    pendingMcpCalls.set(requestId, deferred);
    const settled = deferred.settled.then(() => {
      pendingMcpCalls.delete(requestId);
      deferred.dispose();
    });
    pendingSettlements.add(settled);
    void settled.finally(() => pendingSettlements.delete(settled));
    port.postMessage({ type: 'mcp-call', requestId, id, args });
    return deferred.handle;
  });
  const mcp = context.newObject();
  context.setProp(mcp, 'call', mcpCall);
  context.setProp(context.global, 'mcp', mcp);
  mcp.dispose();
  mcpCall.dispose();

  const log = context.newFunction('log', (...handles) => {
    for (const handle of handles) {
      const result = appendOutput(logs, context?.dump(handle));
      outputTruncated ||= result.truncated;
    }
    return context?.undefined;
  });
  const consoleObject = context.newObject();
  context.setProp(consoleObject, 'log', log);
  context.setProp(consoleObject, 'info', log);
  context.setProp(consoleObject, 'warn', log);
  context.setProp(context.global, 'console', consoleObject);
  consoleObject.dispose();
  log.dispose();

  try {
    const evaluation = runGuest(() => context?.evalCode(`(async () => {\n${code}\n})()`));
    if (!evaluation) return { error: 'MCP code context was unavailable.', output: logs.join('\n') };
    if (evaluation.error) {
      const messageHandle = context.getProp(evaluation.error, 'message');
      const message = context.getString(messageHandle);
      messageHandle.dispose();
      evaluation.error.dispose();
      return {
        error:
          remainingCpuMs === 0
            ? 'MCP code exceeded the 10 second CPU execution budget.'
            : message || 'MCP code could not be evaluated.',
        output: logs.join('\n'),
      };
    }

    const promise = evaluation.value;
    while (context.getPromiseState(promise).type === 'pending') {
      runPendingJobs();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    runPendingJobs();
    const state = context.getPromiseState(promise);
    promise.dispose();
    if (state.type === 'pending')
      return { error: 'MCP code did not settle.', output: logs.join('\n') };
    if (state.type === 'rejected') {
      const messageHandle = context.getProp(state.error, 'message');
      const message = context.getString(messageHandle);
      messageHandle.dispose();
      state.error.dispose();
      return { error: message || 'MCP code failed.', output: logs.join('\n') };
    }
    state.value.dispose();
    await Promise.allSettled(pendingSettlements);
    return {
      output: logs.join('\n'),
      outputBytes: Buffer.byteLength(logs.join('\n')),
      ...(outputTruncated ? { truncated: true, outputLimitBytes: maxOutputBytes } : {}),
    };
  } catch (error) {
    return {
      error:
        remainingCpuMs === 0
          ? 'MCP code exceeded the 10 second CPU execution budget.'
          : error instanceof Error
            ? error.message
            : String(error),
      output: logs.join('\n'),
    };
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

port.on('message', (message: Message) => {
  if (message.type === 'mcp-result') {
    const deferred = pendingMcpCalls.get(message.requestId);
    if (!deferred || !context) return;
    const value = context.newString(json(message.result) ?? 'null');
    deferred.resolve(value);
    value.dispose();
    return;
  }

  void execute(message.code)
    .then((result) => port.postMessage({ type: 'result', result }))
    .catch((error: unknown) =>
      port.postMessage({
        type: 'result',
        result: { error: error instanceof Error ? error.message : String(error) },
      }),
    );
});
