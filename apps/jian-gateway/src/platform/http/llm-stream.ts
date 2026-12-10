import { once } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LlmEvent } from '../../core/llm/ports.js';

const STREAM_TIMEOUT_MS = 120_000;

export async function sendLlmStream(
  request: FastifyRequest,
  reply: FastifyReply,
  prepare: (signal: AbortSignal) => Promise<AsyncIterable<LlmEvent>>,
  shutdown: AbortSignal,
): Promise<void> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  const signal = AbortSignal.any([abort.signal, shutdown]);
  const timer = setTimeout(stop, STREAM_TIMEOUT_MS);
  timer.unref();
  reply.raw.once('close', stop);
  request.raw.once('aborted', stop);

  try {
    const events = await prepare(signal);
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
        if (!reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)) {
          // Aborting the wait removes its drain/error listeners, including on a closed socket.
          await once(reply.raw, 'drain', { signal });
        }
      }
    } catch {
      if (!signal.aborted && !reply.raw.destroyed) {
        reply.raw.write(
          'event: error\ndata: {"type":"error","error":"The agent could not complete the request."}\n\n',
        );
      }
    }
  } finally {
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
