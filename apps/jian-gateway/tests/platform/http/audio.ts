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
      async listVoices() {
        return [{ id: 'Aoede', label: 'Aoede' }];
      },
      async speak(tenantId, selection, text) {
        expect(selection).toMatchObject({
          provider: 'google',
          voiceId: 'Kore',
          language: 'pt-BR',
        });
        expect(tenantId).toBe('audioowner');
        expect(text).toBe(speech);
        return { bytes: recording, mimeType: 'audio/wav' };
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
      async *stream({ provider, modelId, messages, tools }) {
        expect(provider).toBe('google');
        expect(modelId).toBe('fixture-agent-model');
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

    expect(await (await send('/settings/defaults', owner.token)).json()).toMatchObject({
      speech: null,
    });
    const gemini = await send('/providers', owner.token, 'POST', {
      provider: 'google',
      mode: 'api',
      credential: 'synthetic-gemini-key',
    });
    expect(gemini.status).toBe(201);
    const { id: speechAccountId } = (await gemini.json()) as { id: string };
    const voices = `/media/voices?provider=google&accountId=${speechAccountId}`;
    expect((await send(voices)).status).toBe(401);
    expect(await (await send(voices, owner.token)).json()).toEqual([
      { id: 'Aoede', label: 'Aoede' },
    ]);
    const selection = {
      provider: 'google',
      accountId: speechAccountId,
      voiceId: 'Aoede',
      language: 'pt-BR',
    };
    expect(
      (await send('/settings/defaults', other.token, 'PATCH', { speech: selection })).status,
    ).toBe(400);
    expect(
      (await send('/settings/defaults', owner.token, 'PATCH', { speech: selection })).status,
    ).toBe(200);
    expect(await (await send('/settings/defaults', owner.token)).json()).toMatchObject({
      audioAccountId,
      speech: selection,
    });

    const groq = await send('/providers', owner.token, 'POST', {
      provider: 'groq',
      mode: 'api',
      credential: 'synthetic-groq-key',
    });
    expect(groq.status).toBe(201);
    const { id: groqAccountId } = (await groq.json()) as { id: string };
    const updated = await send('/settings/defaults', owner.token, 'PATCH', {
      audioAccountId: groqAccountId,
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      audioAccountId: groqAccountId,
      speech: selection,
      liveVoice: null,
    });

    const live = {
      liveVoice: {
        provider: 'xai',
        accountId: audioAccountId,
        voiceId: 'liora',
        language: 'pt-BR',
      },
    };
    expect((await send('/settings/defaults', undefined, 'PATCH', live)).status).toBe(401);
    expect((await send('/settings/defaults', other.token, 'PATCH', live)).status).toBe(400);
    expect(
      (
        await send('/settings/defaults', owner.token, 'PATCH', {
          liveVoice: { provider: 'xai', accountId: groqAccountId },
        })
      ).status,
    ).toBe(400);
    expect((await send('/settings/defaults', owner.token, 'PATCH', live)).status).toBe(200);
    expect(await (await send('/settings/defaults', owner.token)).json()).toMatchObject({
      ...live,
      audioAccountId: groqAccountId,
      speech: selection,
    });

    const defaultsPath = `/agents/${id}/defaults`;
    expect((await send(defaultsPath)).status).toBe(401);
    expect((await send(defaultsPath, other.token)).status).toBe(404);
    const initialDefaults = await (await send(defaultsPath, owner.token)).json();
    expect(initialDefaults).toMatchObject({
      overrides: {},
      effective: { ...live, speech: selection },
    });

    const off = { liveVoice: { disabled: true } };
    const disabled = await send(defaultsPath, owner.token, 'PATCH', { values: off, inherit: [] });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({
      inherited: live,
      overrides: off,
      effective: off,
    });
    const blocked = await send('/media/live', owner.token, 'POST', {
      agentId: id,
      ...live.liveVoice,
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: 'Live calls are turned off in Defaults.' });
    const choose = { liveVoice: null };
    const askWhenCalling = await send(defaultsPath, owner.token, 'PATCH', {
      values: choose,
      inherit: [],
    });
    expect(askWhenCalling.status).toBe(200);
    expect(await askWhenCalling.json()).toMatchObject({
      inherited: live,
      overrides: choose,
      effective: choose,
    });

    const override = {
      liveVoice: {
        provider: 'google',
        accountId: speechAccountId,
        voiceId: 'Kore',
        language: 'en-GB',
      },
      audioAccountId: null,
      conversationModel: {
        provider: 'google',
        accountId: speechAccountId,
        modelId: 'fixture-agent-model',
      },
      speech: { ...selection, voiceId: 'Kore' },
    };
    const saveDefaults = { values: override, inherit: [] };
    expect((await send(defaultsPath, other.token, 'PATCH', saveDefaults)).status).toBe(404);
    const saved = await send(defaultsPath, owner.token, 'PATCH', saveDefaults);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ overrides: override, effective: override });
    expect(
      (await send(`/media/transcriptions?agentId=${id}`, owner.token, 'POST', upload)).status,
    ).toBe(409);
    expect(
      (await send(`/media/transcriptions?agentId=${id}`, other.token, 'POST', upload)).status,
    ).toBe(404);

    const path = `/llm/agents/${id}/conversations`;
    const reply = await send(`${path}/stream`, owner.token, 'POST', {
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
    expect(audio.headers.get('content-type')).toBe('audio/wav');
    expect(Buffer.from(await audio.arrayBuffer())).toEqual(recording);
    expect(await (await send(`${path}/${thread}`, owner.token)).text()).toContain(audioId);
    const reset = await send(defaultsPath, owner.token, 'PATCH', {
      values: {},
      inherit: ['speech', 'audioAccountId', 'conversationModel'],
    });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toMatchObject({
      overrides: {},
      effective: { audioAccountId: groqAccountId, speech: selection },
    });
    expect((await send(`${path}/${thread}`, owner.token, 'DELETE')).status).toBe(204);
    expect((await send(playable, owner.token)).status).toBe(404);
  } finally {
    await http.stop('SIGTERM');
  }
}
