/** Bridge MCP calls to a resource-limited QuickJS worker thread. */
import { Worker } from 'node:worker_threads';

const maxCodeBytes = 48_000;

type McpCall = (id: string, args: Record<string, unknown>) => Promise<unknown>;
type WorkerMessage =
  | { type: 'mcp-call'; requestId: number; id: string; args: Record<string, unknown> }
  | { type: 'result'; result: unknown };

/**
 * Run model-authored JavaScript away from the Gateway event loop. The worker
 * has no host capabilities except the request/response bridge for MCP tools.
 */
export async function executeMcpCode(code: string, signal: AbortSignal, callMcp: McpCall) {
  if (Buffer.byteLength(code) > maxCodeBytes)
    return { error: 'MCP code exceeds the 48 KB source limit.' };
  signal.throwIfAborted();

  const development = import.meta.url.endsWith('.ts');
  const worker = new Worker(
    new URL(
      development ? './code-execution-worker.ts' : './code-execution-worker.js',
      import.meta.url,
    ),
    development ? { execArgv: ['--import', 'tsx'] } : {},
  );

  return new Promise<unknown>((resolve, reject) => {
    let settled = false;
    const finish = (result?: unknown, error?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      void worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    const onAbort = () =>
      finish(
        undefined,
        signal.reason instanceof Error ? signal.reason : new Error('MCP execution was cancelled.'),
      );

    signal.addEventListener('abort', onAbort, { once: true });
    worker.on('message', (message: WorkerMessage) => {
      if (message.type === 'result') {
        finish(message.result);
        return;
      }

      void callMcp(message.id, message.args).then(
        (result) => {
          if (!settled)
            worker.postMessage({ type: 'mcp-result', requestId: message.requestId, result });
        },
        (error: unknown) => {
          if (settled) return;
          worker.postMessage({
            type: 'mcp-result',
            requestId: message.requestId,
            result: { error: error instanceof Error ? error.message : String(error) },
          });
        },
      );
    });
    worker.once('error', (error) =>
      finish(undefined, error instanceof Error ? error : new Error(String(error))),
    );
    worker.once('exit', (code) => {
      if (!settled && code !== 0)
        finish(undefined, new Error(`MCP code worker exited with code ${code}.`));
      else if (!settled) finish({ error: 'MCP code worker exited before returning a result.' });
    });
    worker.postMessage({ type: 'execute', code });
  });
}
