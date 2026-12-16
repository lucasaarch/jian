import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { eq } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from 'pg';
import { afterEach, expect, it, vi } from 'vitest';
import { createJianApp } from '#gateway/app.js';
import { type JianGatewayConfig, readConfig } from '#gateway/config.js';
import { providers } from '#gateway/schema.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.unstubAllGlobals();
});

async function disposableDatabase(adminUrl: string) {
  const name = `jian_providers_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  cleanup.push(async () => {
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  return `http://127.0.0.1:${address.port}`;
}

async function cloudIssuer() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const key = { ...(await exportJWK(publicKey)), kid: 'provider-fixture' };
  const origin = await listen(
    createServer((_request, reply) => {
      reply.setHeader('Content-Type', 'application/json');
      reply.end(JSON.stringify({ keys: [key] }));
    }),
  );

  return {
    origin,
    async headers(tenantId: string) {
      const token = await new SignJWT({ tenant_id: tenantId })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: key.kid })
        .setSubject('fixture-user')
        .setIssuer(origin)
        .setAudience('jian-gateway')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return { Authorization: `Bearer ${token}` };
    },
  };
}

async function startGateway(config: JianGatewayConfig) {
  const app = createJianApp(config);
  cleanup.push(() => app.stop('SIGTERM'));
  const origin = await app.start();
  return { app, origin };
}

function call(
  origin: string,
  path: string,
  headers: Record<string, string>,
  method = 'GET',
  body?: unknown,
) {
  return fetch(origin + path, {
    method,
    headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(4_000),
  });
}

const providerPath = '/v1/providers';
const modelPath = '/v1/llm/models';

it.skipIf(!databaseUrl)(
  'connects, switches, rotates and revokes provider credentials through HTTP',
  async () => {
    if (!databaseUrl) return;
    const samples = new Map([
      ['Bearer set-up-key-a', 'model-a'],
      ['Bearer set-up-key-b', 'model-b'],
      ['Bearer updated-key-a', 'model-new'],
    ]);
    const upstream = await listen(
      createServer((request, reply) => {
        const model = samples.get(request.headers.authorization ?? '');
        if (request.url !== '/v1/models' || !model) return reply.writeHead(401).end();
        reply.setHeader('Content-Type', 'application/json');
        reply.end(JSON.stringify({ data: [{ id: model, display_name: model }] }));
      }),
    );
    const accessToken = randomBytes(32).toString('base64url');
    const { app, origin } = await startGateway(
      readConfig({
        PORT: '0',
        DATABASE_URL: await disposableDatabase(databaseUrl),
        JIAN_LOCAL_ACCESS_TOKEN: accessToken,
        JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      }),
    );
    const headers = { Authorization: `Bearer ${accessToken}` };
    const connect = (label: string, credential: string) =>
      call(origin, providerPath, headers, 'POST', {
        provider: 'openai-compatible',
        mode: 'api',
        baseUrl: `${upstream}/v1`,
        credential,
        label,
      });
    const [first, second] = await Promise.all([
      connect('First', 'set-up-key-a'),
      connect('Second', 'set-up-key-b'),
    ]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstAccount: { id: string } = await first.json();
    await second.json();
    const list = await call(origin, providerPath, headers);
    const rows = (await list.json()) as { active: boolean }[];
    expect(rows).toHaveLength(2);
    expect(rows.filter((account) => account.active)).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('set-up-key');

    const [stored] = await app.database.db
      .select({ credential: providers.credential })
      .from(providers)
      .where(eq(providers.id, firstAccount.id));
    expect(stored?.credential.includes(Buffer.from('set-up-key-a'))).toBe(false);

    const firstPath = `${providerPath}/${firstAccount.id}`;
    expect((await call(origin, `${firstPath}/activate`, headers, 'POST')).status).toBe(200);
    const rename = await call(origin, firstPath, headers, 'PATCH', { label: 'Work account' });
    expect(await rename.json()).toMatchObject({ label: 'Work account', active: true });
    const catalog = await call(origin, '/v1/catalog', headers);
    expect(await catalog.json()).toMatchObject({
      providers: {
        items: expect.arrayContaining([expect.objectContaining({ id: firstAccount.id })]),
        total: 2,
      },
    });

    const query = `${modelPath}?provider=openai-compatible&accountId=${firstAccount.id}`;
    const models = await call(origin, query, headers);
    expect(await models.json()).toMatchObject([{ id: 'model-a' }]);
    const rotated = await call(origin, `${firstPath}/reconnect`, headers, 'POST', {
      credential: 'updated-key-a',
    });
    expect(rotated.status).toBe(200);
    const nextModels = await call(origin, query, headers);
    expect(await nextModels.json()).toMatchObject([{ id: 'model-new' }]);

    expect((await call(origin, firstPath, headers, 'DELETE')).status).toBe(204);
    expect((await call(origin, query, headers)).status).toBe(409);
    expect((await call(origin, `${firstPath}/activate`, headers, 'POST')).status).toBe(404);
  },
);

it.skipIf(!databaseUrl)(
  'resumes ChatGPT sign-in on another active replica and keeps accounts tenant scoped',
  async () => {
    if (!databaseUrl) return;
    const cloud = await cloudIssuer();
    const alpha = await cloud.headers('alpha');
    const bravo = await cloud.headers('bravo');
    const accessToken = `fixture.${Buffer.from(
      JSON.stringify({
        exp: Math.floor(Date.now() / 1000) + 600,
        'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' },
      }),
    ).toString('base64url')}.fixture`;

    const realFetch = fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === 'https://auth.openai.com/api/accounts/deviceauth/usercode') {
        return Promise.resolve(
          Response.json({ user_code: 'FIXTURE', device_auth_id: 'fixture-device', interval: 3 }),
        );
      }
      if (url.href === 'https://auth.openai.com/api/accounts/deviceauth/token') {
        return Promise.resolve(
          Response.json({ authorization_code: 'fixture-code', code_verifier: 'fixture-verifier' }),
        );
      }
      if (url.href === 'https://auth.openai.com/oauth/token') {
        return Promise.resolve(
          Response.json({ access_token: accessToken, refresh_token: 'fixture-refresh' }),
        );
      }
      if (url.hostname === 'chatgpt.com') {
        const headers = new Headers(init?.headers);
        if (headers.get('authorization') !== `Bearer ${accessToken}`) {
          return Promise.resolve(new Response(null, { status: 401 }));
        }
        return Promise.resolve(
          Response.json({
            models: [
              { slug: 'gpt-6-sol', supported_reasoning_levels: [{ effort: 'low' }] },
              { slug: 'hidden-model', visibility: 'hidden' },
            ],
          }),
        );
      }
      if (url.hostname === 'models.dev') {
        return Promise.resolve(
          Response.json({
            openai: {
              models: {
                'gpt-6-sol': { name: 'Sol', limit: { context: 1000 }, tool_call: true },
              },
            },
          }),
        );
      }
      return realFetch(input, init);
    });

    const config = readConfig({
      PORT: '0',
      TENANCY_MODE: 'cloud',
      JIAN_CLOUD_URL: cloud.origin,
      DATABASE_URL: await disposableDatabase(databaseUrl),
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      JIAN_REDIS_URL: redisUrl,
    });
    const first = await startGateway(config);
    const loginPath = `${providerPath}/openai/device-login`;
    const started = await call(first.origin, loginPath, alpha, 'POST', {});
    expect(started.status).toBe(200);
    const { loginId } = (await started.json()) as { loginId: string };
    const statusPath = `${loginPath}/${loginId}`;
    expect((await call(first.origin, statusPath, bravo)).status).toBe(404);

    const second = await startGateway(config);
    await first.app.stop('SIGTERM');
    await expect
      .poll(
        async () => {
          const response = await call(second.origin, statusPath, alpha);
          return response.json();
        },
        { timeout: 10_000 },
      )
      .toMatchObject({
        status: 'connected',
        account: { provider: 'openai', mode: 'subscription' },
      });

    const alphaModels = await call(second.origin, `${modelPath}?provider=openai`, alpha);
    expect(await alphaModels.json()).toEqual([
      {
        id: 'gpt-6-sol',
        displayName: 'Sol',
        contextWindow: 1000,
        reasoningEfforts: ['low'],
        fast: true,
        tools: true,
      },
    ]);
    const bravoAccounts = await call(second.origin, providerPath, bravo);
    expect(await bravoAccounts.json()).toEqual([]);
    const bravoModels = await call(second.origin, `${modelPath}?provider=openai`, bravo);
    expect(bravoModels.status).toBe(409);

    let internalConnections = 0;
    const internal = await listen(
      createServer().on('connection', () => {
        internalConnections += 1;
      }),
    );
    const connectingInternal = await call(second.origin, providerPath, alpha, 'POST', {
      provider: 'openai-compatible',
      mode: 'api',
      credential: 'fixture-secret',
      baseUrl: internal.replace('http:', 'https:'),
    });
    expect(connectingInternal.status).toBe(201);
    const internalModels = await call(
      second.origin,
      `${modelPath}?provider=openai-compatible`,
      alpha,
    );
    expect(internalModels.status).toBe(502);
    expect(internalConnections).toBe(0);

    const imageAccount = await call(second.origin, providerPath, alpha, 'POST', {
      provider: 'replicate',
      mode: 'api',
      credential: 'fixture-secret',
    });
    expect(imageAccount.status).toBe(201);
    const { id } = (await imageAccount.json()) as { id: string };
    const images = await call(
      second.origin,
      `/v1/llm/image-models?provider=replicate&accountId=${id}`,
      alpha,
    );
    expect(images.status).toBe(200);
    expect(await images.json()).toEqual([
      { id: 'black-forest-labs/flux-schnell', label: 'FLUX.1 Schnell' },
    ]);
  },
);

async function followEvents(
  origin: string,
  headers: Record<string, string>,
  cursor?: string,
  includeDefaults = true,
) {
  const abort = new AbortController();
  const response = await fetch(
    `${origin}/v1/events${includeDefaults ? '?includeDefaults=true' : ''}`,
    {
      headers: { ...headers, ...(cursor ? { 'Last-Event-ID': cursor } : {}) },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]),
    },
  );
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Expected a Gateway event stream.');

  const close = async () => {
    abort.abort();
    await reader.cancel().catch(() => {});
  };
  cleanup.push(close);
  const decoder = new TextDecoder();
  let buffer = '';

  return {
    close,
    async next(): Promise<{
      type: string;
      cursor: string;
      resource?: string;
      action?: string;
      id?: string;
    }> {
      for (;;) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (data) return JSON.parse(data.slice(6));
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error('The Gateway event stream ended.');
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

it.skipIf(!databaseUrl)(
  'shares model defaults and committed catalog events across active replicas',
  async () => {
    if (!databaseUrl) return;
    const cloud = await cloudIssuer();
    const alpha = await cloud.headers('alpha');
    const bravo = await cloud.headers('bravo');
    const config = readConfig({
      PORT: '0',
      TENANCY_MODE: 'cloud',
      JIAN_CLOUD_URL: cloud.origin,
      DATABASE_URL: await disposableDatabase(databaseUrl),
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      JIAN_REDIS_URL: redisUrl,
    });
    const first = await startGateway(config);
    const feed = await followEvents(first.origin, alpha);
    expect(await feed.next()).toEqual({ type: 'ready', cursor: '0' });

    const createdAgent = await call(first.origin, '/v1/agents', alpha, 'POST', {
      name: 'Defaults Agent',
    });
    expect(createdAgent.status).toBe(201);
    const { id: agentId } = (await createdAgent.json()) as { id: string };
    const createdProvider = await call(first.origin, providerPath, alpha, 'POST', {
      provider: 'openai',
      mode: 'api',
      credential: 'fixture-default-key',
    });
    expect(createdProvider.status).toBe(201);
    const { id: accountId } = (await createdProvider.json()) as { id: string };
    expect(await feed.next()).toEqual({
      type: 'change',
      resource: 'agents',
      action: 'created',
      id: agentId,
      cursor: '1',
    });
    expect(await feed.next()).toEqual({
      type: 'change',
      resource: 'providers',
      action: 'created',
      id: accountId,
      cursor: '2',
    });
    await feed.close();

    const second = await startGateway(config);
    const following = await followEvents(second.origin, alpha, '2');
    expect(await following.next()).toEqual({ type: 'ready', cursor: '2' });
    const defaultsPath = '/v1/settings/defaults';
    const agentPath = `/v1/agents/${agentId}/defaults`;
    const selection = { provider: 'openai', accountId, modelId: 'fixture-model' };

    const wrongTenant = await call(second.origin, defaultsPath, bravo, 'PATCH', {
      conversationModel: selection,
    });
    expect(wrongTenant.status).toBe(400);
    expect((await call(second.origin, agentPath, bravo)).status).toBe(404);

    const setDefault = await call(first.origin, defaultsPath, alpha, 'PATCH', {
      conversationModel: selection,
    });
    expect(setDefault.status).toBe(200);
    expect(await following.next()).toMatchObject({
      type: 'change',
      resource: 'defaults',
      cursor: '3',
    });
    expect(await (await call(second.origin, agentPath, alpha)).json()).toMatchObject({
      inherited: { conversationModel: selection },
      effective: { conversationModel: selection },
      overrides: {},
    });
    const cleared = await call(second.origin, agentPath, alpha, 'PATCH', {
      values: { conversationModel: null },
      inherit: [],
    });
    expect(await cleared.json()).toMatchObject({
      inherited: { conversationModel: selection },
      overrides: { conversationModel: null },
      effective: { conversationModel: null },
    });
    expect(await following.next()).toMatchObject({
      type: 'change',
      resource: 'defaults',
      id: agentId,
      cursor: '4',
    });
    await following.close();

    // An older Desktop can resume from an agent/provider cursor and skip defaults events.
    const olderClient = await followEvents(first.origin, alpha, '2', false);
    expect(await olderClient.next()).toEqual({ type: 'ready', cursor: '4' });
    await olderClient.close();

    await first.app.stop('SIGTERM');
    const afterRestart = await startGateway(config);
    const stored = await call(afterRestart.origin, agentPath, alpha);
    expect(await stored.json()).toMatchObject({ overrides: { conversationModel: null } });
    const inheritedAgain = await call(afterRestart.origin, agentPath, alpha, 'PATCH', {
      values: {},
      inherit: ['conversationModel'],
    });
    expect(await inheritedAgain.json()).toMatchObject({
      overrides: {},
      effective: { conversationModel: selection },
    });

    const isolatedFeed = await followEvents(second.origin, bravo, '4');
    expect(await isolatedFeed.next()).toEqual({ type: 'reset', cursor: '0' });
    const disconnected = expect(isolatedFeed.next()).rejects.toThrow();
    await second.app.stop('SIGTERM');
    await disconnected;
  },
);
