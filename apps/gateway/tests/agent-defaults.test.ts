import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { WebSearch } from '../src/web/service.js';
import { testServices } from './helpers/services.js';

async function setup() {
  const services = await testServices();
  const { providers, profiles } = services;
  const first = await profiles.createProfile({ name: 'Sky', instructions: 'Help.' });
  const second = await profiles.createProfile({ name: 'River', instructions: 'Help.' });
  const { id: providerId } = await providers.createProvider({
    name: 'Gemini',
    kind: 'google',
    secret: 'synthetic-google-key',
  });
  const model = (modelId: string) => ({ providerId, modelId });
  await providers.setModelDefaults({
    conversation: model('gemini-2.5-flash'),
    speech: model('gemini-3.8-flash-tts'),
  });
  return { services, first: first.id, second: second.id, model, providers };
}

it('isolates new conversations, explicit selections and restored inheritance across agents', async () => {
  const { services, first, second, model, providers } = await setup();
  const run = async (profileId: string, explicit?: ReturnType<typeof model>) => {
    const session = await services.sessions.createSession(profileId, { title: 'New session' });
    return (
      await services.runs.submit(profileId, session.id, {
        text: 'Hello',
        requestKey: session.id,
        model: explicit,
      })
    ).model?.modelId;
  };
  const conversation = model('gemini-3.7-flash');
  await providers.patchAgentDefaults(first, {
    values: { conversation, speech: 'disabled' },
    inherit: [],
  });
  expect(await run(first)).toBe(conversation.modelId);
  expect(await run(second)).toBe('gemini-2.5-flash');
  expect(await run(first, model('gemini-3-pro'))).toBe('gemini-3-pro');
  expect((await providers.modelDefaults()).speech).toEqual(model('gemini-3.8-flash-tts'));
  await providers.setModelDefaults({ conversation: model('gemini-2.5-pro') });
  expect((await providers.modelDefaults(first)).conversation).toEqual(conversation);
  expect(
    await providers.patchAgentDefaults(first, { values: {}, inherit: ['conversation'] }),
  ).toEqual({ speech: 'disabled' });
  expect(await run(first)).toBe('gemini-2.5-pro');
});

it('merges simultaneous independent edits, preserves explicit nulls and rolls back invalid changes', async () => {
  const { first, second, providers, model } = await setup();
  await Promise.all([
    providers.patchAgentDefaults(first, {
      values: { channel: null, audio: model('gemini-2.5-flash') },
      inherit: [],
    }),
    providers.patchAgentDefaults(first, { values: { live: { mode: 'off' } }, inherit: [] }),
  ]);
  expect(await providers.liveCallDefaults(first)).toEqual({ mode: 'off' });
  expect(await providers.liveCallDefaults(second)).toEqual({ mode: 'ask' });
  await expect(
    providers.patchAgentDefaults(first, {
      values: { audio: model('gemini-3.8-flash-tts') },
      inherit: ['live'],
    }),
  ).rejects.toThrow('cannot run');
  expect(await providers.agentDefaults(first)).toEqual({
    channel: null,
    audio: model('gemini-2.5-flash'),
    live: { mode: 'off' },
  });
  expect(await providers.agentDefaults(second)).toEqual({});
});

it('uses agent search preferences without switching the installation or sharing credentials', async () => {
  const { first, second, services, providers } = await setup();
  const web = new WebSearch(services.store, services.gatewayVault, async (url) =>
    Response.json(
      String(url).includes('brave.com')
        ? {
            web: { results: [{ title: 'Brave', description: 'Test', url: 'https://example.com' }] },
          }
        : { results: [] },
    ),
  );
  await web.configure({ provider: 'tavily', apiKey: 'synthetic-tavily' });
  await web.configure({ provider: 'brave', apiKey: 'synthetic-brave' });
  await providers.patchAgentDefaults(first, { values: { search: 'brave' }, inherit: [] });
  const options = { maxResults: 1, topic: 'general' as const };
  expect(await web.search('query', options, undefined, first)).toMatchObject([{ title: 'Brave' }]);
  expect(await web.search('query', options, undefined, second)).toEqual([]);
  await web.remove('brave');
  await expect(web.search('query', options, undefined, first)).rejects.toThrow('not configured');
});

it('protects agent defaults and rejects unknown agents and conflicting edits', async () => {
  const { services, first } = await setup();
  const token = 'synthetic-agent-defaults-test-admin-token';
  const app = createApp({ ...services, token, logger: false });
  const url = `/v1/profiles/${first}/defaults`;
  const headers = { authorization: `Bearer ${token}` };
  try {
    for (const method of ['GET', 'PATCH'] as const)
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers })).json()).toEqual({});
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url,
          headers,
          payload: { values: { image: 'disabled' }, inherit: ['image'] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/profiles/00000000-0000-4000-8000-000000000000/defaults',
          headers,
        })
      ).statusCode,
    ).toBe(404);
  } finally {
    await app.close();
  }
});

it('follows a change of active credential without pinning inherited fields', async () => {
  const { providers, first, second, model } = await setup();
  await providers.patchAgentDefaults(first, {
    values: { conversation: model('gemini-3.7-flash'), image: 'disabled' },
    inherit: [],
  });
  const account = await providers.createProvider({
    name: 'Second',
    kind: 'google',
    secret: 'synthetic-key-two',
  });
  expect(await providers.agentDefaults(first)).toEqual({
    conversation: { providerId: account.id, modelId: 'gemini-3.7-flash' },
    image: 'disabled',
  });
  expect(await providers.agentDefaults(second)).toEqual({});
});
