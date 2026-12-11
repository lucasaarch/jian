import { asValue } from 'awilix';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { AudioGateway } from '../../../src/core/media/audio.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

const recording = Buffer.from('synthetic-audio');
const speech = 'This is a fixture voice reply.';

export async function expectConversationAudio(
  database: PostgresDatabase,
  config: JianGatewayConfig,
) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-provisioning-token',
  });
  container.register('database', asValue(database));
  container.register(
    'audioGateway',
    asValue<AudioGateway>({
      async transcribe(tenantId, accountId, input) {
        expect(tenantId).toBe('audioowner');
        expect(accountId).toMatch(/^[0-9a-f-]+$/);
        expect(input).toEqual({ mediaType: 'audio/wav', data: recording.toString('base64') });
        return 'A transcript in the original language.';
      },
      async speak(tenantId, _accountId, text) {
        expect(tenantId).toBe('audioowner');
        expect(text).toBe(speech);
        return { bytes: recording, mimeType: 'audio/mpeg' };
      },
    }),
  );
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: async () => [],
      async complete() {
        throw new Error('This fixture uses streaming.');
      },
      async *stream({ messages, tools }) {
        if (
          messages.at(-1)?.role === 'user' &&
          tools?.some(({ name }) => name === 'generate_speech')
        ) {
          yield {
            type: 'tool-call',
            toolCallId: 'speech-1',
            toolName: 'generate_speech',
            input: { text: speech },
          };
          yield { type: 'finish', reason: 'tool-calls' };
        } else {
          yield { type: 'text-delta', text: 'Done.' };
          yield { type: 'finish', reason: 'stop' };
        }
      },
    }),
  );
  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute('audioowner');
  const other = await provision.execute('audioother');
  const http = container.resolve<JianHttpServer>('httpServer');
  const send = (path: string, token?: string, method = 'GET', body?: unknown) =>
    fetch(`http://127.0.0.1:${config.PORT}/v1${path}`, {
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
    const upload = { mediaType: 'audio/wav', data: recording.toString('base64') };
    expect((await send('/media/transcriptions', undefined, 'POST', upload)).status).toBe(401);
    expect((await send('/media/transcriptions', owner.token, 'POST', upload)).status).toBe(409);
    const created = await send('/agents', owner.token, 'POST', { name: 'Voice fixture' });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const connected = await send('/providers', owner.token, 'POST', {
      provider: 'xai',
      mode: 'api',
      credential: 'synthetic-voice-key',
    });
    expect(connected.status).toBe(201);
    const { id: audioAccountId } = (await connected.json()) as { id: string };
    expect(
      (await send('/settings/defaults', other.token, 'PATCH', { audioAccountId })).status,
    ).toBe(400);
    expect(
      (await send('/settings/defaults', owner.token, 'PATCH', { audioAccountId })).status,
    ).toBe(200);
    expect(await (await send('/media/transcriptions', owner.token, 'POST', upload)).json()).toEqual(
      { text: 'A transcript in the original language.' },
    );

    const path = `/llm/agents/${id}/conversations`;
    const reply = await send(`${path}/stream`, owner.token, 'POST', {
      provider: 'openai',
      modelId: 'fixture-chat-model',
      messages: [{ role: 'user', content: 'Reply with a voice note.' }],
    });
    expect(reply.status).toBe(200);
    const events = await reply.text();
    const audioId = events.match(/"audioId":"([^"]+)"/)?.[1];
    const thread = events.match(/"conversationId":"([^"]+)"/)?.[1];
    expect(audioId).toBeDefined();
    expect(thread).toBeDefined();
    expect(events).not.toContain(recording.toString('base64'));

    const playable = `/media/audio/${audioId}`;
    expect((await send(playable)).status).toBe(401);
    expect((await send(playable, other.token)).status).toBe(404);
    const audio = await send(playable, owner.token);
    expect(audio.headers.get('content-type')).toBe('audio/mpeg');
    expect(Buffer.from(await audio.arrayBuffer())).toEqual(recording);
    expect(await (await send(`${path}/${thread}`, owner.token)).text()).toContain(audioId);
    expect((await send(`${path}/${thread}`, owner.token, 'DELETE')).status).toBe(204);
    expect((await send(playable, owner.token)).status).toBe(404);
  } finally {
    await http.stop('SIGTERM');
  }
}
