import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { JianCloudController } from '../../../src/platform/http/controllers/jian-cloud-controller.js';
import { registerTenantContext } from '../../../src/platform/http/tenant-context.js';
import {
  type CloudGatewayLink,
  type CloudLinkStore,
  JianCloud,
} from '../../../src/platform/plugins/jian-cloud.js';

afterEach(() => vi.unstubAllGlobals());

it('routes authenticated tenants through distinct Cloud credentials and validates provider responses', async () => {
  const first = 'synthetic-gateway-token-for-tenant-a';
  const second = 'synthetic-gateway-token-for-tenant-b';
  const flow = '310e973d-1fb9-4015-b5d2-17679e674ad6';
  const upstream = vi.fn(async (url: URL, options: RequestInit) => {
    if (url.pathname === '/v1/plugins/github/flows') {
      expect(options.method).toBe('POST');
      expect(options.headers).toMatchObject({ authorization: `Bearer ${first}` });
      expect(options.redirect).toBe('error');
      return Response.json(
        {
          id: flow,
          expiresAt: '2030-01-01T12:00:00Z',
          authorizeUrl: 'https://github.com/login/oauth/authorize',
          installUrl: 'https://github.com/apps/sample/installations/new',
          secret: 'provider-only-field',
        },
        { status: 201 },
      );
    }
    expect(options.headers).toMatchObject({ authorization: `Bearer ${second}` });
    expect(url.pathname).toBe(`/v1/plugins/notion/flows/${flow}/complete`);
    expect(options.body).toBeUndefined();
    return Response.json({ id: flow, workspaceId: 'sample-workspace', workspaceName: 'Sample' });
  });
  vi.stubGlobal('fetch', upstream);
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerTenantContext(app, {
    mode: 'cloud',
    resolveTenant: {
      execute: async (token: string) => (['alpha', 'beta', 'gamma'].includes(token) ? token : null),
    },
  });
  new JianCloudController({
    jianCloud: new JianCloud('https://cloud.example.test', {
      read: async (tenant) =>
        tenant === 'alpha' ? { token: first } : tenant === 'beta' ? { token: second } : undefined,
      replace: async () => false,
    }),
  }).register(app);
  try {
    const url = '/v1/cloud/plugins/github/flows';
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url, headers: { authorization: 'Bearer gamma' } }))
        .statusCode,
    ).toBe(503);
    const started = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: 'Bearer alpha' },
    });
    expect(started.statusCode).toBe(201);
    expect(started.json()).toMatchObject({ id: flow });
    expect(started.json()).not.toHaveProperty('secret');
    const completed = await app.inject({
      method: 'POST',
      url: `/v1/cloud/plugins/notion/flows/${flow}/complete`,
      headers: { authorization: 'Bearer beta' },
      payload: {},
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({ workspaceId: 'sample-workspace' });
  } finally {
    await app.close();
  }
});

it('keeps the linking credential on the gateway through login and revocation', async () => {
  const origin = 'https://cloud.example.test';
  const flow = {
    id: '310e973d-1fb9-4015-b5d2-17679e674ad6',
    code: 'ABC12345',
    expiresAt: '2099-05-01T00:00:00Z',
    authorizeUrl: 'https://github.com/login/oauth/authorize?state=sample',
  };
  let saved: CloudGatewayLink | undefined;
  let approved = false;
  let upstreamToken = '';
  let revoked = false;
  vi.stubGlobal('fetch', async (url: URL, options: RequestInit) => {
    expect(url.href).toBe(`${origin}/v1/auth/gateway/link`);
    const header = new Headers(options.headers).get('authorization') ?? '';
    if (options.method === 'POST') {
      expect(header).toMatch(/^Bearer [A-Za-z0-9_-]{43}$/);
      upstreamToken = header.slice(7);
      return Response.json(flow, { status: 201 });
    }
    expect(header).toBe(`Bearer ${upstreamToken}`);
    if (options.method === 'DELETE') {
      revoked = true;
      return new Response(null, { status: 204 });
    }
    return Response.json(
      approved ? { status: 'connected', login: 'bot-owner' } : { status: 'pending' },
    );
  });
  const store: CloudLinkStore = {
    read: async (tenant) => (tenant === 'local' ? saved : undefined),
    async replace(tenant, previous, next) {
      expect(tenant).toBe('local');
      if (previous !== saved?.token) return false;
      saved = next;
      return true;
    },
  };
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerTenantContext(app, {
    mode: 'local',
    localAccessToken: 'local-gateway-test-token',
    resolveTenant: { execute: async () => null },
  });
  const cloud = new JianCloud(origin, store);
  new JianCloudController({ jianCloud: cloud }).register(app);
  const headers = { authorization: 'Bearer local-gateway-test-token' };
  const url = '/v1/cloud/account';
  try {
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(401);
    const started = await app.inject({ method: 'POST', url, headers });
    expect(started.statusCode).toBe(201);
    expect(started.json()).toEqual(flow);
    expect(await cloud.configured('local')).toBe(false);
    const pending = await app.inject({ url, headers });
    expect(pending.json()).toMatchObject({ status: 'authorizing', code: flow.code });
    approved = true;
    expect((await app.inject({ url, headers })).json()).toEqual({
      status: 'connected',
      login: 'bot-owner',
    });
    expect(await new JianCloud(origin, store).configured('local')).toBe(true);
    expect(await cloud.configured('other')).toBe(false);
    expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204);
    expect(revoked).toBe(true);
    expect((await app.inject({ url, headers })).json()).toEqual({ status: 'disconnected' });
  } finally {
    await app.close();
  }
});
