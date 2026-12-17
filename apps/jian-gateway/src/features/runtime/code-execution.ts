/** Run tool orchestration in a resource-limited QuickJS worker. */
import { Worker } from 'node:worker_threads';

const maxCodeBytes = 48_000;

export type CodeToolBridge = {
  callMcp(id: string, args: Record<string, unknown>): Promise<unknown>;
  searchJianTools(query: string, offset: number, limit: number): Promise<unknown>;
  describeJianTool(name: string): Promise<unknown>;
  callJianTool(name: string, args: Record<string, unknown>): Promise<unknown>;
};

type WorkerMessage =
  | {
      type: 'tool-request';
      requestId: number;
      operation: keyof CodeToolBridge;
      input: unknown[];
    }
  | { type: 'result'; result: unknown };

/**
 * Keep JavaScript execution away from the Gateway event loop. The sandbox has
 * no host APIs; each MCP or Jian tool request crosses this narrow RPC bridge.
 */
export async function executeToolCode(code: string, signal: AbortSignal, bridge: CodeToolBridge) {
  if (Buffer.byteLength(code) > maxCodeBytes)
    return { error: 'Tool code exceeds the 48 KB source limit.' };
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
        signal.reason instanceof Error ? signal.reason : new Error('Tool code was cancelled.'),
      );

    signal.addEventListener('abort', onAbort, { once: true });
    worker.on('message', (message: WorkerMessage) => {
      if (message.type === 'result') {
        finish(message.result);
        return;
      }

      const handler = bridge[message.operation] as (...input: unknown[]) => Promise<unknown>;
      void handler(...message.input).then(
        (result) => {
          if (!settled)
            worker.postMessage({ type: 'tool-response', requestId: message.requestId, result });
        },
        (error: unknown) => {
          if (settled) return;
          worker.postMessage({
            type: 'tool-response',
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
        finish(undefined, new Error(`Tool code worker exited with code ${code}.`));
      else if (!settled) finish({ error: 'Tool code worker exited before returning a result.' });
    });
    worker.postMessage({ type: 'execute', code });
  });
}
