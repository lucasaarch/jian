import { randomUUID } from 'node:crypto';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import type { LiveVoiceEvent } from '../../../src/core/media/live-conversation.js';
import { liveProviders } from '../../../src/core/media/live-voice-provider.js';
import { LiveVoiceController } from '../../../src/platform/http/controllers/live-voice-controller.js';

it('isolates live audio and session termination by tenant, and releases the voice connection', async () => {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('tenantId', null);
  app.addHook('onRequest', async (request) => {
    request.tenantId = request.headers.authorization?.slice('Bearer '.length) ?? null;
  });
  let upstream: AbortSignal | undefined;
  let publish: ((event: LiveVoiceEvent) => void) | undefined;
  let forwarded: string[] = [];
  const conversationId = randomUUID();
  new LiveVoiceController({
    liveConversation: {
      async connect({ emit, signal }) {
        upstream = signal;
        publish = emit;
        forwarded = [];
        return {
          audio: (data) => forwarded.push(data),
          async message(_id, content) {
            if (typeof content === 'string') forwarded.push(content);
            return { conversationId, delegated: typeof content !== 'string' };
          },
          finish: async () => ({ conversationId }),
        };
      },
    },
  }).register(app);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const abort = new AbortController();
  const call = (
    path: string,
    method: string,
    token?: string,
    body?: unknown,
    requestSignal: AbortSignal = abort.signal,
  ) =>
    fetch(`${address}/v1/media/live${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([requestSignal, AbortSignal.timeout(3000)]),
    });
  const input = { agentId: randomUUID(), accountId: randomUUID() };
  try {
    expect((await call('', 'POST', undefined, { ...input, provider: 'openai' })).status).toBe(401);
    for (const provider of liveProviders) {
      const stream = await call('', 'POST', 'voice-owner', { ...input, provider });
      expect(stream.status).toBe(200);
      expect(stream.headers.get('content-type')).toContain('text/event-stream');
      if (!stream.body) throw new Error('Expected a live voice stream.');
      const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
      const first = await reader.read();
      const { sessionId } = JSON.parse(first.value?.trim().slice('data: '.length) ?? '{}') as {
        sessionId: string;
      };
      const sound = { frames: ['AAA=', 'AAE='] };
      expect((await call('', 'POST', 'voice-owner', { ...input, provider })).status).toBe(409);
      expect((await call(`/${sessionId}/audio`, 'POST', 'other-owner', sound)).status).toBe(404);
      expect((await call(`/${sessionId}`, 'DELETE', 'other-owner')).status).toBe(204);
      expect(upstream?.aborted).toBe(false);
      expect((await call(`/${sessionId}/audio`, 'POST', 'voice-owner', sound)).status).toBe(204);
      expect(forwarded).toEqual(sound.frames);
      const typed = { id: randomUUID(), content: 'Check the schedule.' };
      expect((await call(`/${sessionId}/message`, 'POST', 'other-owner', typed)).status).toBe(404);
      expect(
        (await call(`/${sessionId}/message`, 'POST', 'voice-owner', { ...typed, content: '  ' }))
          .status,
      ).toBe(400);
      const delivered = await call(`/${sessionId}/message`, 'POST', 'voice-owner', typed);
      expect(delivered.status).toBe(202);
      expect(await delivered.json()).toEqual({ conversationId, delegated: false });
      expect(forwarded).toEqual([...sound.frames, typed.content]);
      publish?.({ type: 'audio', data: 'AAA=' });
      expect((await reader.read()).value).toContain('"data":"AAA="');
      const ended = await call(`/${sessionId}`, 'DELETE', 'voice-owner');
      expect(ended.status).toBe(200);
      expect(await ended.json()).toEqual({ conversationId });
      expect((await reader.read()).done).toBe(true);
      expect(upstream?.aborted).toBe(true);
      expect((await call(`/${sessionId}/audio`, 'POST', 'voice-owner', sound)).status).toBe(404);
      expect((await call(`/${sessionId}/message`, 'POST', 'voice-owner', typed)).status).toBe(404);
    }
    const failed = await call('', 'POST', 'voice-owner', { ...input, provider: 'xai' });
    if (!failed.body) throw new Error('Expected a live voice stream.');
    const events = failed.body.pipeThrough(new TextDecoderStream()).getReader();
    expect((await events.read()).value).toContain('"type":"ready"');
    publish?.({ type: 'error', message: 'The provider ended the call.' });
    expect((await events.read()).value).toContain('The provider ended the call.');
    expect((await events.read()).done).toBe(true);
    expect(upstream?.aborted).toBe(true);

    const client = new AbortController();
    const disconnected = await call(
      '',
      'POST',
      'voice-owner',
      { ...input, provider: 'google' },
      client.signal,
    );
    if (!disconnected.body) throw new Error('Expected a live voice stream.');
    const reader = disconnected.body.getReader();
    expect((await reader.read()).done).toBe(false);
    client.abort();
    await expect.poll(() => upstream?.aborted).toBe(true);
  } finally {
    abort.abort();
    app.server.closeAllConnections();
    await app.close();
  }
}, 8_000);
