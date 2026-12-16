import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  type CodexDeviceLogin,
  CodexDeviceLoginCapacityError,
  DEVICE_LOGIN_RETENTION_MS,
} from '#gateway/core/providers/codex-device-login.js';
import type { ConnectProviderUseCase } from '#gateway/core/providers/connect-provider.js';
import type { ManageProviders } from '#gateway/core/providers/manage-providers.js';
import { InvalidProviderConnectionError, providerKinds } from '#gateway/core/providers/provider.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { httpError, tenantRouteErrorResponses } from '#gateway/platform/http/schemas/common.js';

const providerResponse = z.object({
  id: z.uuid(),
  provider: z.enum(providerKinds),
  mode: z.enum(['api', 'subscription']),
  credentialKind: z.enum(['api-key', 'subscription-token']),
  label: z.string(),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
  baseUrl: z.string().nullable(),
});
const connectBody = z.object({
  provider: z.enum(providerKinds),
  mode: z.enum(['api', 'subscription']),
  credential: z.string().min(1).max(16_384),
  label: z.string().max(60).optional(),
  baseUrl: z.string().max(500).optional(),
});
const providerParams = z.object({ id: z.uuid() });

export class ProvidersController implements HttpController {
  constructor({
    connectProvider,
    manageProviders,
    codexDeviceLogin,
  }: {
    connectProvider: ConnectProviderUseCase;
    manageProviders: ManageProviders;
    codexDeviceLogin: CodexDeviceLogin;
  }) {
    this.connectProvider = connectProvider;
    this.manageProviders = manageProviders;
    this.codexDeviceLogin = codexDeviceLogin;
  }

  private readonly connectProvider: ConnectProviderUseCase;
  private readonly manageProviders: ManageProviders;
  private readonly codexDeviceLogin: CodexDeviceLogin;

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();

    routes.post(
      '/v1/providers/openai/device-login',
      {
        config: { retainSlotMs: DEVICE_LOGIN_RETENTION_MS },
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'startCodexLogin',
          summary: 'Start ChatGPT subscription sign-in',
          body: z.object({ accountId: z.uuid().optional() }).default({}),
          response: {
            200: z.object({
              loginId: z.uuid(),
              verificationUrl: z.url(),
              userCode: z.string(),
            }),
            429: z.object({ error: z.string() }),
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.codexDeviceLogin.start(
            request.tenantId,
            request.body.accountId,
            request.replicaSignal,
          );
        } catch (error) {
          if (error instanceof CodexDeviceLoginCapacityError) {
            return reply.code(429).send({ error: error.message });
          }
          if (error instanceof InvalidProviderConnectionError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );

    routes.get(
      '/v1/providers/openai/device-login/:id',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'getCodexLogin',
          summary: 'Read ChatGPT subscription sign-in status',
          params: z.object({ id: z.uuid() }),
          response: {
            200: z.object({
              status: z.enum(['pending', 'connected', 'failed']),
              account: providerResponse.optional(),
              error: z.string().optional(),
            }),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const status = this.codexDeviceLogin.status(request.tenantId, request.params.id);
        if (!status) return reply.code(404).send(httpError.notFound);
        return status;
      },
    );

    routes.get(
      '/v1/providers',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'listProviders',
          summary: 'List connected provider accounts',
          response: { 200: z.array(providerResponse), 401: z.object({ error: z.string() }) },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.manageProviders.list(request.tenantId);
      },
    );

    routes.post(
      '/v1/providers',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'connectProvider',
          summary: 'Connect a provider account',
          body: connectBody,
          response: { ...tenantRouteErrorResponses, 201: providerResponse },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const account = await this.connectProvider.execute({
            tenantId: request.tenantId,
            ...request.body,
          });
          return reply.code(201).send(account);
        } catch (error) {
          if (error instanceof InvalidProviderConnectionError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );

    routes.post(
      '/v1/providers/:id/reconnect',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'reconnectProvider',
          summary: 'Replace credentials for a connected account',
          params: providerParams,
          body: z.object({ credential: z.string().min(1).max(16_384) }),
          response: {
            ...tenantRouteErrorResponses,
            200: providerResponse,
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const account = await this.manageProviders.update(request.tenantId, request.params.id, {
            credential: request.body.credential,
          });
          if (!account) return reply.code(404).send(httpError.notFound);
          return account;
        } catch (error) {
          if (error instanceof InvalidProviderConnectionError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );

    routes.patch(
      '/v1/providers/:id',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'updateProvider',
          summary: 'Edit a provider account label',
          params: providerParams,
          body: z.object({ label: z.string().min(1).max(60) }),
          response: {
            ...tenantRouteErrorResponses,
            200: providerResponse,
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const account = await this.manageProviders.update(request.tenantId, request.params.id, {
            label: request.body.label,
          });
          if (!account) return reply.code(404).send(httpError.notFound);
          return account;
        } catch (error) {
          if (error instanceof InvalidProviderConnectionError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );

    routes.post(
      '/v1/providers/:id/activate',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'activateProvider',
          summary: 'Activate a provider account',
          params: providerParams,
          response: {
            200: providerResponse,
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const account = await this.manageProviders.activate(request.tenantId, request.params.id);
        if (!account) return reply.code(404).send(httpError.notFound);
        return account;
      },
    );

    routes.delete(
      '/v1/providers/:id',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Providers'],
          'x-jian-desktop': 'gateway',
          operationId: 'revokeProvider',
          summary: 'Revoke a provider account and delete its credential',
          params: providerParams,
          response: {
            204: z.null(),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const revoked = await this.manageProviders.revoke(request.tenantId, request.params.id);
        if (!revoked) return reply.code(404).send(httpError.notFound);
        return reply.code(204).send(null);
      },
    );
  }
}
