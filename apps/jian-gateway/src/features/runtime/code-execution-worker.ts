/** Untrusted tool orchestration runtime; host operations use a narrow RPC bridge. */
import { parentPort } from 'node:worker_threads';
import type {
  QuickJSContext,
  QuickJSDeferredPromise,
  QuickJSHandle,
  QuickJSRuntime,
} from 'quickjs-emscripten';
import { getQuickJS } from 'quickjs-emscripten';

const maxOutputBytes = 24_000;
const cpuBudgetMs = 10_000;
const memoryLimitBytes = 64 * 1024 * 1024;

type Message =
  | { type: 'execute'; code: string }
  | { type: 'tool-response'; requestId: number; result: unknown };

const parent = parentPort;
if (!parent) throw new Error('Tool code worker requires a parent thread.');
const port = parent;

let context: QuickJSContext | undefined;
let runtime: QuickJSRuntime | undefined;
let nextRequestId = 1;
const pendingToolCalls = new Map<number, QuickJSDeferredPromise>();
const deferredPromises = new Set<QuickJSDeferredPromise>();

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
  const quickContext = context;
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
          ? 'Tool code exceeded the 10 second CPU execution budget.'
          : message || 'Tool code could not process pending work.',
      );
    }
    result.dispose();
    if (remainingCpuMs === 0)
      throw new Error('Tool code exceeded the 10 second CPU execution budget.');
  }

  function request(operation: string, input: unknown[]) {
    const requestId = nextRequestId++;
    const deferred = context?.newPromise();
    if (!deferred || !context) return context?.undefined;
    pendingToolCalls.set(requestId, deferred);
    trackDeferred(deferred, requestId);
    port.postMessage({ type: 'tool-request', requestId, operation, input });
    return deferred.handle;
  }

  function trackDeferred(deferred: QuickJSDeferredPromise, requestId?: number) {
    deferredPromises.add(deferred);
    void deferred.settled.then(() => {
      if (requestId !== undefined) pendingToolCalls.delete(requestId);
      if (deferredPromises.delete(deferred)) deferred.dispose();
    });
  }

  function bridgeFunction(
    name: string,
    operation: string,
    readInput: (handles: QuickJSHandle[]) => unknown[] | null,
  ) {
    return quickContext.newFunction(name, (...handles) => {
      const input = readInput(handles);
      if (!input) {
        const deferred = quickContext.newPromise();
        trackDeferred(deferred);
        const error = quickContext.newError(`${name} received invalid arguments.`);
        deferred.reject(error);
        error.dispose();
        return deferred.handle;
      }
      return request(operation, input);
    });
  }

  const objectArguments = (handles: QuickJSHandle[]) => {
    const [nameHandle, argsHandle] = handles;
    if (!nameHandle || !argsHandle) return null;
    const name = quickContext.getString(nameHandle);
    const args = quickContext.dump(argsHandle);
    return name && args && typeof args === 'object' && !Array.isArray(args) ? [name, args] : null;
  };
  const mcpCall = bridgeFunction('mcp.call', 'callMcp', objectArguments);
  const mcp = context.newObject();
  context.setProp(mcp, 'call', mcpCall);
  context.setProp(context.global, 'mcp', mcp);
  mcp.dispose();
  mcpCall.dispose();

  const jian = context.newObject();
  const searchTools = bridgeFunction('jian.search_tools', 'searchJianTools', (handles) => {
    const queryHandle = handles[0];
    if (!queryHandle) return null;
    const query = quickContext.getString(queryHandle);
    const offsetHandle = handles[1];
    const limitHandle = handles[2];
    const offset = offsetHandle ? quickContext.getNumber(offsetHandle) : 0;
    const limit = limitHandle ? quickContext.getNumber(limitHandle) : 20;
    return query.trim() &&
      Number.isInteger(offset) &&
      offset >= 0 &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 50
      ? [query, offset, limit]
      : null;
  });
  const describeTool = bridgeFunction('jian.describe_tool', 'describeJianTool', (handles) => {
    const nameHandle = handles[0];
    const name = nameHandle ? quickContext.getString(nameHandle) : '';
    return name ? [name] : null;
  });
  const callTool = bridgeFunction('jian.call', 'callJianTool', objectArguments);
  context.setProp(jian, 'search_tools', searchTools);
  context.setProp(jian, 'describe_tool', describeTool);
  context.setProp(jian, 'call', callTool);
  context.setProp(context.global, 'jian', jian);
  jian.dispose();
  searchTools.dispose();
  describeTool.dispose();
  callTool.dispose();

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
    if (!evaluation)
      return { error: 'Tool code context was unavailable.', output: logs.join('\n') };
    if (evaluation.error) {
      const messageHandle = context.getProp(evaluation.error, 'message');
      const message = context.getString(messageHandle);
      messageHandle.dispose();
      evaluation.error.dispose();
      return {
        error:
          remainingCpuMs === 0
            ? 'Tool code exceeded the 10 second CPU execution budget.'
            : message || 'Tool code could not be evaluated.',
        output: logs.join('\n'),
      };
    }

    const promise = evaluation.value;
    try {
      runPendingJobs();
      let state = quickContext.getPromiseState(promise);
      while (state.type === 'pending') {
        await new Promise((resolve) => setTimeout(resolve, 5));
        runPendingJobs();
        state = quickContext.getPromiseState(promise);
      }
      if (state.type === 'rejected') {
        try {
          const message = quickContext.getProp(state.error, 'message');
          try {
            return {
              error: quickContext.getString(message) || 'Tool code failed.',
              output: logs.join('\n'),
            };
          } finally {
            message.dispose();
          }
        } finally {
          state.error.dispose();
        }
      }
      state.value.dispose();
    } finally {
      if (promise.alive) promise.dispose();
    }
    await Promise.all([...deferredPromises].map(({ settled }) => settled));
    return {
      output: logs.join('\n'),
      outputBytes: Buffer.byteLength(logs.join('\n')),
      ...(outputTruncated ? { truncated: true, outputLimitBytes: maxOutputBytes } : {}),
    };
  } catch (error) {
    return {
      error:
        remainingCpuMs === 0
          ? 'Tool code exceeded the 10 second CPU execution budget.'
          : error instanceof Error
            ? error.message
            : String(error),
      output: logs.join('\n'),
    };
  } finally {
    pendingToolCalls.clear();
    for (const deferred of deferredPromises) deferred.dispose();
    deferredPromises.clear();
    context.dispose();
    runtime.dispose();
  }
}

port.on('message', (message: Message) => {
  if (message.type === 'tool-response') {
    const deferred = pendingToolCalls.get(message.requestId);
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
