import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ConversationFiles } from '#gateway/core/media/conversation-files.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

export class ConversationFilesController implements HttpController {
  constructor(private readonly deps: { conversationFiles: ConversationFiles }) {}
  register(app: FastifyInstance) {
    app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().get(
      '/v1/agents/:agentId/conversations/:conversationId/files/:fileId',
      {
        schema: {
          tags: ['Conversations'],
          security: [{ bearerAuth: [] }],
          'x-jian-desktop': 'gateway',
          operationId: 'downloadConversationFile',
          summary: 'Download an attachment from this conversation',
          params: z.object({ agentId: z.uuid(), conversationId: z.uuid(), fileId: z.uuid() }),
          response: {
            200: z.string().meta({
              content: {
                'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
              },
            }),
            404: errorResponseSchema,
            ...tenantRouteErrorResponses,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const { agentId, conversationId, fileId } = request.params;
        const file = await this.deps.conversationFiles.read(
          { tenantId: request.tenantId, agentId, conversationId },
          fileId,
        );
        if (!file) return reply.code(404).send(httpError.notFound);
        const binary: FastifyReply = reply;
        return binary
          .type('application/octet-stream')
          .header('cache-control', 'private, no-store')
          .header('content-disposition', 'attachment')
          .header('x-content-type-options', 'nosniff')
          .send(Buffer.from(file.data, 'base64'));
      },
    );
  }
}
