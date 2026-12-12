import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { gatewaySecrets } from '../../../src/platform/database/schema.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';
import type { MasterKeyring } from '../../../src/platform/security/master-keyring.js';
import { SearchProviderAdapter } from '../../../src/platform/web-search/search-provider-adapter.js';

export async function expectWebSearch(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-provisioning-token',
  });
  const tavilyKey = 'synthetic-tavily-key';
  const braveKey = 'synthetic-brave-key';
  const requests: string[] = [];

  container.register('database', asValue(database));
  container.register(
    'webSearchGateway',
    asValue(
      new SearchProviderAdapter(async (target, init) => {
        const url = new URL(String(target));
        const headers = new Headers(init?.headers);
        requests.push(url.hostname);
        if (url.hostname === 'api.tavily.com') {
          expect(init?.method).toBe('POST');
          expect(headers.get('authorization')).toBe(`Bearer ${tavilyKey}`);
          expect(JSON.parse(String(init?.body))).toMatchObject({
            query: 'Spring gardens',
            max_results: 5,
            include_raw_content: false,
          });
          return Response.json({
            results: [
              {
                title: 'Tavily guide',
                url: 'https://example.com/tavily',
                content: 'A planting guide.',
              },
              { title: 'Duplicate', url: 'https://example.com/tavily', content: 'Another copy.' },
              { title: 'Unsafe result', url: 'file:///etc/hosts', content: 'Ignored.' },
            ],
          });
        }
        expect(url.hostname).toBe('api.search.brave.com');
        expect(headers.get('x-subscription-token')).toBe(braveKey);
        expect(url.searchParams.get('q')).toBe('Spring gardens');
        return Response.json({
          web: {
            results: [
              {
                title: 'Brave guide',
                url: 'https://example.com/brave',
                description: 'Spring plants.',
              },
            ],
          },
        });
      }),
    ),
  );
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: async () => [],
      async complete() {
        throw new Error('The fixture uses streaming.');
      },
      async *stream(input) {
        if (
          input.messages.some(
            ({ role, content }) =>
              role === 'system' &&
              typeof content === 'string' &&
              content.startsWith('Write a short title for a conversation'),
          )
        ) {
          yield { type: 'text-delta', text: 'Spring gardens' };
        } else if (input.modelId === 'conversation-default-fixture') {
          yield { type: 'text-delta', text: 'Default conversation model was used.' };
        } else if (input.messages.at(-1)?.role === 'tool') {
          yield { type: 'text-delta', text: 'I found a garden guide.' };
        } else if (input.tools?.some(({ name }) => name === 'web_search')) {
          yield {
            type: 'tool-call',
            toolName: 'web_search',
            toolCallId: 'search-1',
            input: { query: 'Spring gardens' },
          };
          yield { type: 'finish', reason: 'tool-calls' };
          return;
        } else {
          yield { type: 'text-delta', text: 'Web search is unavailable.' };
        }
        yield { type: 'finish', reason: 'stop' };
      },
    }),
  );
  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute(`search${randomUUID().slice(0, 8)}`);
  const other = await provision.execute(`search${randomUUID().slice(0, 8)}`);
  const http = container.resolve<JianHttpServer>('httpServer');
  const origin = `http://127.0.0.1:${config.PORT}/v1`;
  const request = (path: string, token?: string, method = 'GET', body?: unknown) =>
    fetch(origin + path, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });

  try {
    await http.start();
    expect((await request('/web-search')).status).toBe(401);
    expect(
      (await request('/web-search', undefined, 'PUT', { provider: 'tavily', apiKey: tavilyKey }))
        .status,
    ).toBe(401);
    const created = await request('/agents', owner.token, 'POST', { name: 'Search fixture' });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const turn = (
      selection: { provider?: string; modelId?: string } = {
        provider: 'openai-compatible',
        modelId: 'example-model',
      },
    ) =>
      request(`/llm/agents/${id}/conversations/stream`, owner.token, 'POST', {
        ...selection,
        messages: [{ role: 'user', content: 'Search for spring gardens.' }],
      });

    const defaults = '/settings/defaults';
    expect((await request(defaults)).status).toBe(401);
    expect(
      (await request(defaults, undefined, 'PATCH', { webSearchProvider: 'brave' })).status,
    ).toBe(401);
    expect((await turn({})).status).toBe(400);
    expect((await turn({ modelId: 'partial-request' })).status).toBe(400);
    expect(
      (await request(defaults, owner.token, 'PATCH', { webSearchProvider: 'brave' })).status,
    ).toBe(400);

    const before = await turn();
    expect(await before.text()).toContain('Web search is unavailable.');
    expect(requests).toEqual([]);

    const connect = await request('/web-search', owner.token, 'PUT', {
      provider: 'tavily',
      apiKey: tavilyKey,
    });
    expect(connect.status).toBe(200);
    expect(await connect.json()).toEqual({ providers: ['tavily'] });
    expect(await (await request('/web-search', other.token)).json()).toEqual({ providers: [] });
    const otherConnection = await request('/web-search', other.token, 'PUT', {
      provider: 'tavily',
      apiKey: 'synthetic-other-key',
    });
    expect(otherConnection.status).toBe(200);
    const [secret] = await database.db
      .select()
      .from(gatewaySecrets)
      .where(eq(gatewaySecrets.tenantId, owner.tenantId));
    expect(secret?.name).toBe(`web-search:${owner.tenantId}`);
    expect(JSON.stringify(secret)).not.toContain(tavilyKey);
    const keyring = container.resolve<MasterKeyring>('masterKeyring');
    await database.db
      .update(gatewaySecrets)
      .set({
        envelope: keyring.encryptCredential(
          owner.tenantId,
          `web-search:${owner.tenantId}`,
          JSON.stringify({ provider: 'tavily', apiKey: tavilyKey }),
        ),
      })
      .where(eq(gatewaySecrets.tenantId, owner.tenantId));
    expect(await (await request('/web-search', owner.token)).json()).toEqual({
      providers: ['tavily'],
    });

    const tavily = await turn();
    const events = await tavily.text();
    expect(events).toContain('event: tool-call');
    expect(events).toContain('event: tool-result');
    expect(events).toContain('Tavily guide');
    expect(events).not.toContain('Unsafe result');
    expect(events).not.toContain('Duplicate');
    expect(events).not.toContain(tavilyKey);
    const conversation = events.match(/"conversationId":"([^"]+)"/)?.[1];
    expect(conversation).toBeDefined();
    const history = await request(`/llm/agents/${id}/conversations/${conversation}`, owner.token);
    expect(await history.text()).toContain('https://example.com/tavily');

    const connections = await Promise.all([
      request('/web-search', owner.token, 'PUT', { provider: 'brave', apiKey: braveKey }),
      request('/web-search', owner.token, 'PUT', { provider: 'tavily', apiKey: tavilyKey }),
    ]);
    expect(connections.map(({ status }) => status)).toEqual([200, 200]);
    expect(await (await request('/web-search', owner.token)).json()).toEqual({
      providers: expect.arrayContaining(['tavily', 'brave']),
    });
    expect(await (await turn()).text()).toContain('Tavily guide');
    const connectedModel = await request('/providers', owner.token, 'POST', {
      provider: 'openai',
      mode: 'api',
      credential: 'synthetic-model-credential',
    });
    expect(connectedModel.status).toBe(201);
    const { id: accountId } = (await connectedModel.json()) as { id: string };
    const conversationModel = {
      provider: 'openai',
      accountId,
      modelId: 'conversation-default-fixture',
    };
    expect((await request(defaults, other.token, 'PATCH', { conversationModel })).status).toBe(400);
    expect(
      (
        await request(defaults, owner.token, 'PATCH', {
          webSearchProvider: 'brave',
          conversationModel,
        })
      ).status,
    ).toBe(200);
    expect(await (await request(defaults, owner.token)).json()).toEqual({
      webSearchProvider: 'brave',
      conversationModel,
      imageGenerationModel: null,
      audioAccountId: null,
      speech: null,
      liveVoice: null,
    });
    expect(await (await request(defaults, other.token)).json()).toEqual({
      webSearchProvider: null,
      conversationModel: null,
      imageGenerationModel: null,
      audioAccountId: null,
      speech: null,
      liveVoice: null,
    });
    expect(await (await turn({})).text()).toContain('Default conversation model was used.');
    expect(await (await turn()).text()).toContain('Brave guide');
    expect(
      await (await request(defaults, owner.token, 'PATCH', { webSearchProvider: null })).json(),
    ).toEqual({
      webSearchProvider: null,
      conversationModel,
      imageGenerationModel: null,
      audioAccountId: null,
      speech: null,
      liveVoice: null,
    });
    expect(await (await turn()).text()).toContain('Tavily guide');
    expect(await (await request('/web-search/tavily', owner.token, 'DELETE')).json()).toEqual({
      providers: ['brave'],
    });
    expect(await (await turn()).text()).toContain('Brave guide');
    expect(requests).toEqual([
      'api.tavily.com',
      'api.tavily.com',
      'api.search.brave.com',
      'api.tavily.com',
      'api.search.brave.com',
    ]);
    expect(await (await request('/web-search/brave', owner.token, 'DELETE')).json()).toEqual({
      providers: [],
    });
    expect(await (await turn()).text()).toContain('Web search is unavailable.');
    expect(await (await request('/web-search', other.token)).json()).toEqual({
      providers: ['tavily'],
    });
  } finally {
    await http.stop('SIGTERM');
  }
}
