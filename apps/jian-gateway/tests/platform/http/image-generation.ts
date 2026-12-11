import { asValue } from 'awilix';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ImageGenerationGateway } from '../../../src/core/images/generate-image.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVx8AAAAASUVORK5CYII=',
  'base64',
);

export async function expectImageGeneration(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-provisioning-token',
  });
  container.register('database', asValue(database));
  container.register(
    'imageGenerationGateway',
    asValue<ImageGenerationGateway>({
      async listImageModels() {
        return [{ id: 'black-forest-labs/flux-schnell', label: 'FLUX.1 Schnell' }];
      },
      async generate({ prompt, selection }) {
        expect(selection).toMatchObject({
          provider: 'replicate',
          modelId: 'black-forest-labs/flux-schnell',
        });
        expect(prompt).toBe('A watercolor of a garden.');
        return { bytes: png, mimeType: 'image/png' };
      },
    }),
  );
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: async () => [],
      async complete() {
        throw new Error('The fixture uses streaming.');
      },
      async *stream(input) {
        const last = input.messages.at(-1);
        if (
          last?.role === 'user' &&
          last.content === 'Generate an image.' &&
          input.tools?.some(({ name }) => name === 'generate_image')
        ) {
          yield {
            type: 'tool-call',
            toolName: 'generate_image',
            toolCallId: 'image-1',
            input: { prompt: 'A watercolor of a garden.' },
          };
          yield { type: 'finish', reason: 'tool-calls' };
          return;
        }
        yield { type: 'text-delta', text: 'Garden picture' };
        yield { type: 'finish', reason: 'stop' };
      },
    }),
  );
  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute('imageowner');
  const other = await provision.execute('imageother');
  const http = container.resolve<JianHttpServer>('httpServer');
  const send = (route: string, token?: string, method = 'GET', body?: unknown) =>
    fetch(`http://127.0.0.1:${config.PORT}/v1${route}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
  try {
    await http.start();
    const created = await send('/agents', owner.token, 'POST', { name: 'Art fixture' });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const connected = await send('/providers', owner.token, 'POST', {
      provider: 'replicate',
      mode: 'api',
      credential: 'synthetic-image-credential',
    });
    expect(connected.status).toBe(201);
    const { id: accountId } = (await connected.json()) as { id: string };
    const defaults = {
      imageGenerationModel: {
        provider: 'replicate',
        accountId,
        modelId: 'black-forest-labs/flux-schnell',
      },
    };
    const catalog = `/llm/image-models?provider=replicate&accountId=${accountId}`;
    expect((await send(catalog)).status).toBe(401);
    expect(await (await send(catalog, owner.token)).json()).toEqual([
      { id: 'black-forest-labs/flux-schnell', label: 'FLUX.1 Schnell' },
    ]);
    const turn = () =>
      send(`/llm/agents/${id}/conversations/stream`, owner.token, 'POST', {
        provider: 'openai',
        modelId: 'fixture-text-model',
        messages: [{ role: 'user', content: 'Generate an image.' }],
      });

    expect(await (await turn()).text()).not.toContain('generate_image');
    expect((await send('/settings/defaults', other.token, 'PATCH', defaults)).status).toBe(400);
    expect((await send('/settings/defaults', owner.token, 'PATCH', defaults)).status).toBe(200);
    const events = await (await turn()).text();
    const imageId = events.match(/"imageId":"([^"]+)"/)?.[1];
    const conversationId = events.match(/"conversationId":"([^"]+)"/)?.[1];
    expect(imageId).toBeDefined();
    expect(conversationId).toBeDefined();
    expect(events).not.toContain(png.toString('base64'));

    const imagePath = `/media/images/${imageId}`;
    const conversationPath = `/llm/agents/${id}/conversations/${conversationId}`;
    expect((await send(imagePath)).status).toBe(401);
    expect((await send(imagePath, other.token)).status).toBe(404);
    const image = await send(imagePath, owner.token);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
    expect(await (await send(conversationPath, owner.token)).text()).toContain(imageId);
    expect((await send(conversationPath, owner.token, 'DELETE')).status).toBe(204);
    expect((await send(imagePath, owner.token)).status).toBe(404);
  } finally {
    await http.stop('SIGTERM');
  }
}
