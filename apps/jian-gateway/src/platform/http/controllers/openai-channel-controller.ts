import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ChannelError } from '#gateway/core/channels/channel.js';
import type { ChannelService } from '#gateway/platform/channels/channel-service.js';
import { single } from '#gateway/platform/channels/web-transports.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';

const role = z.enum(['developer', 'system', 'user', 'assistant', 'tool']);
const textBlock = z.object({ type: z.literal('text'), text: z.string().max(16_000) });
const message = z.object({
  role,
  content: z
    .union([z.string().max(16_000), z.array(textBlock).max(16)])
    .nullable()
    .optional(),
});
const groupField = z.object({
  id: z.string().min(1).max(250),
  mentioned: z.boolean().optional(),
  replyToAgent: z.boolean().optional(),
});
const inputSchema = z.object({
  model: z.literal('default'),
  messages: z.array(message).min(1).max(200),
  stream: z.boolean().optional(),
  user: z.string().trim().min(1).max(250).optional(),
  jian_group: groupField.optional(),
});

function openAiError(status: number, message: string) {
  const type =
    status >= 500 ? 'server_error' : status === 429 ? 'rate_limit_error' : 'invalid_request_error';
  return { error: { message, type, code: status === 401 ? 'invalid_api_key' : type } };
}

export class OpenAiChannelController implements HttpController {
  private accepting = 0;

  constructor(private readonly service: ChannelService) {}

  register(app: FastifyInstance) {
    void app.register(async (routes) => {
      routes.setErrorHandler((error, _request, reply) => {
        const invalid =
          typeof error === 'object' &&
          error !== null &&
          'statusCode' in error &&
          error.statusCode === 413;
        if (invalid) return reply.code(413).send(openAiError(413, 'Request body is too large.'));
        return this.failure(reply, error);
      });
      routes.get('/openai/v1/models', async (request) => {
        const channel = await this.service.apiChannel(request.headers);
        return {
          object: 'list',
          data: [
            {
              id: 'default',
              object: 'model',
              created: Math.floor(channel.createdAt.getTime() / 1000),
              owned_by: 'jian',
            },
          ],
        };
      });
      routes.post(
        '/openai/v1/chat/completions',
        { bodyLimit: 2 * 1024 * 1024 },
        async (request, reply) => {
          const channel = await this.service.apiChannel(request.headers);
          const input = inputSchema.safeParse(request.body).data;
          const last = input?.messages.at(-1);
          const text = (
            typeof last?.content === 'string'
              ? last.content
              : last?.content?.map((block) => block.text).join('\n')
          )?.trim();
          if (!input || last?.role !== 'user' || !text || text.length > 16_000)
            throw new ChannelError(
              400,
              'Use the default model and finish with a text user message.',
            );
          if (this.accepting >= 8) throw new ChannelError(429, 'Too many active API requests.');
          const key = single(request.headers['idempotency-key']) ?? randomUUID();
          if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(key))
            throw new ChannelError(400, 'Invalid idempotency key.');

          const requestId = `chatcmpl-${randomUUID()}`;
          const created = Math.floor(Date.now() / 1000);
          const frame = { id: requestId, created, model: input.model };
          const stop = new AbortController();
          const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]);
          const closed = () => {
            if (!reply.raw.writableEnded) stop.abort();
          };
          reply.raw.once('close', closed);
          this.accepting += 1;
          let streaming = false;
          let emittedText = false;
          const chunk = async (
            delta: { role?: 'assistant'; content?: string },
            finish_reason: null | 'stop' = null,
          ) => {
            if (!streaming) {
              reply.hijack();
              streaming = true;
              reply.raw.writeHead(200, {
                'content-type': 'text/event-stream; charset=utf-8',
                'cache-control': 'no-cache, no-transform',
                'x-accel-buffering': 'no',
              });
            }
            const data = {
              ...frame,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta, finish_reason }],
            };
            signal.throwIfAborted();
            if (!reply.raw.write(`data: ${JSON.stringify(data)}\n\n`))
              await once(reply.raw, 'drain', { signal });
          };
          try {
            const output = await this.service.complete(channel, {
              user: input.user ?? 'default',
              group: input.jian_group,
              text,
              requestId: key,
              signal,
              onText: input.stream
                ? async (delta) => {
                    if (!emittedText) await chunk({ role: 'assistant' });
                    emittedText = true;
                    await chunk({ content: delta });
                  }
                : undefined,
            });
            if (!input.stream)
              return {
                ...frame,
                object: 'chat.completion',
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: output.text },
                    finish_reason: 'stop',
                  },
                ],
              };
            if (!emittedText) {
              await chunk({ role: 'assistant' });
              if (output.text) await chunk({ content: output.text });
            }
            await chunk({}, 'stop');
            reply.raw.end('data: [DONE]\n\n');
          } catch (error) {
            if (!streaming) return this.failure(reply, error);
            if (!socketClosed(reply))
              reply.raw.end(
                `data: ${JSON.stringify(openAiError(503, 'The agent turn did not finish.'))}\n\ndata: [DONE]\n\n`,
              );
          } finally {
            this.accepting -= 1;
            reply.raw.off('close', closed);
          }
        },
      );
    });
  }

  private failure(reply: FastifyReply, error: unknown) {
    return error instanceof ChannelError
      ? reply.code(error.status).send(openAiError(error.status, error.message))
      : reply.code(503).send(openAiError(503, 'The agent turn could not complete.'));
  }
}

function socketClosed(reply: FastifyReply) {
  return reply.raw.destroyed || reply.raw.writableEnded;
}
