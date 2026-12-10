import type { FastifyInstance, FastifyReply } from 'fastify';

const MAX_ACTIVE_LLM_REQUESTS = 8;

export function limitLlmRequests(app: FastifyInstance): void {
  let active = 0;
  const slots = new WeakMap<FastifyReply, { handling: boolean; release(): void }>();

  app.addHook('onRequest', async (request, reply) => {
    if (!request.routeOptions.url?.startsWith('/v1/llm/')) return;
    if (active >= MAX_ACTIVE_LLM_REQUESTS) {
      return reply.code(429).send({ error: 'Too many active LLM requests. Try again shortly.' });
    }
    active += 1;
    const slot = {
      handling: false,
      release() {
        if (slot.handling || !slots.delete(reply)) return;
        reply.raw.removeListener('finish', slot.release);
        reply.raw.removeListener('close', slot.release);
        active -= 1;
      },
    };
    slots.set(reply, slot);
    reply.raw.once('finish', slot.release);
    reply.raw.once('close', slot.release);
  });

  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/v1/llm/')) return;
    const handler = route.handler;
    route.handler = async function (request, reply) {
      const slot = slots.get(reply);
      if (!slot) return;
      slot.handling = true;
      try {
        return await handler.call(this, request, reply);
      } finally {
        // A disconnected request still owns its slot until upstream and DB cleanup finish.
        slot.handling = false;
        if (reply.raw.writableFinished || reply.raw.destroyed) slot.release();
      }
    };
  });
}
