import { once } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LlmEvent } from '#gateway/core/llm/ports.js';
import { ContextBudgetError } from '#gateway/core/runtime/context-budget.js';
import type { BrowserRequest } from './browser-requests.js';
import { modelUsage } from './schemas/llm.js';

const STREAM_TIMEOUT_MS = 120_000;

export async function sendLlmStream(
  request: FastifyRequest,
  reply: FastifyReply,
  prepare: (
    signal: AbortSignal,
    sendBrowser: (event: BrowserRequest) => Promise<void>,
  ) => Promise<AsyncIterable<LlmEvent>>,
  shutdown: AbortSignal,
): Promise<void> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  const signal = AbortSignal.any([abort.signal, shutdown]);
  // Saved turns may pause for owner input. Keep idle proxies alive while waiting.
  const saved = request.routeOptions.url?.endsWith('/conversations/stream');
  const timer = setTimeout(stop, saved ? 24 * 60 * 60_000 : STREAM_TIMEOUT_MS).unref();
  const keepAlive = saved
    ? setInterval(() => {
        if (reply.raw.headersSent && !reply.raw.destroyed && !reply.raw.writableNeedDrain)
          reply.raw.write(': waiting\n\n');
      }, 15_000).unref()
    : undefined;
  reply.raw.once('close', stop);
  request.raw.once('aborted', stop);

  async function send(outgoing: LlmEvent | BrowserRequest) {
    signal.throwIfAborted();
    if (!reply.raw.write(`event: ${outgoing.type}\ndata: ${JSON.stringify(outgoing)}\n\n`)) {
      // Aborting the wait removes its drain/error listeners, including on a closed socket.
      await once(reply.raw, 'drain', { signal });
    }
  }

  try {
    const events = await prepare(signal, send);
    if (!signal.aborted) {
      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
      });
    }
    try {
      // Enter the iterator even if the client left during prepare so a saved run can finalize.
      for await (const event of events) {
        if (signal.aborted) break;
        if (event.type === 'reasoning-delta') continue;
        const outgoing =
          event.type === 'usage' ? { ...event, usage: modelUsage.parse(event.usage) } : event;
        await send(outgoing);
      }
    } catch (cause) {
      if (!signal.aborted && !reply.raw.destroyed) {
        const error =
          cause instanceof ContextBudgetError
            ? cause.message
            : 'The agent could not complete the request.';
        reply.raw.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error })}\n\n`);
      }
    }
  } finally {
    clearInterval(keepAlive);
    clearTimeout(timer);
    reply.raw.removeListener('close', stop);
    request.raw.removeListener('aborted', stop);
    if (reply.raw.headersSent && !reply.raw.destroyed) {
      if (signal.aborted) reply.raw.destroy();
      else reply.raw.end();
    } else if (signal.aborted && !reply.raw.destroyed)
      reply.code(504).send({ error: 'The request timed out.' });
  }
}
