import { type ProviderRecord, supportsModelRole } from '@jian/contracts';
import { describe, expect, it } from 'vitest';
import { ModelCatalog } from '../src/providers/catalog-source.js';
import { ProviderModels } from '../src/providers/discovery.js';
import { testServices } from './helpers/services.js';

const selectedOpenAi = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'];

async function setup() {
  const services = await testServices();
  const providerModels = new ProviderModels(services.providers);
  return { services, providerModels };
}

describe('the local curated model catalog', () => {
  it('loads model metadata without contacting any upstream catalog or provider API', async () => {
    let requests = 0;
    const catalog = new ModelCatalog(async () => {
      requests += 1;
      throw new Error('Network access is disabled in this test');
    });

    await catalog.prime();

    expect(requests).toBe(0);
    expect(catalog.lookup('openai', 'gpt-6.3-astra')).toMatchObject({
      displayName: 'GPT-6.3 Astra',
      inputModalities: ['text', 'image', 'pdf', 'audio'],
    });
  });

  it('returns the selected OpenAI models for every account, including subscription accounts', async () => {
    const { services, providerModels } = await setup();
    const apiAccount = await services.providers.createProvider({
      name: 'OpenAI API',
      kind: 'openai',
      secret: 'synthetic-openai-key',
    });
    const subscription: ProviderRecord = {
      id: 'subscription-account',
      name: 'ChatGPT',
      kind: 'openai',
      authMode: 'codex',
      createdAt: new Date().toISOString(),
    };
    const models = new ProviderModels({
      accounts: async () => [subscription],
      providers: () => services.providers.providers(),
    });

    const apiList = await providerModels.list(apiAccount.id);
    const subscriptionList = await models.list(subscription.id);

    expect(apiList.models.map((model) => model.id)).toEqual(selectedOpenAi);
    expect(subscriptionList.models.map((model) => model.id)).toEqual(selectedOpenAi);
    expect(apiList.stale).toBe(false);
    expect(subscriptionList.stale).toBe(false);
    expect(apiList.models[0]).toMatchObject({
      displayName: 'GPT-6.3 Astra',
      known: true,
      reasoningEfforts: expect.arrayContaining(['low', 'medium', 'high']),
    });
  });

  it('returns the selected text and media models for providers', async () => {
    const { services, providerModels } = await setup();
    const xai = await services.providers.createProvider({
      name: 'xAI',
      kind: 'xai',
      secret: 'synthetic-xai-key',
    });
    const google = await services.providers.createProvider({
      name: 'Google',
      kind: 'google',
      secret: 'synthetic-google-key',
    });
    const groq = await services.providers.createProvider({
      name: 'GroqCloud',
      kind: 'groq',
      secret: 'synthetic-groq-key',
    });

    expect((await providerModels.list(xai.id)).models.map((model) => model.id)).toEqual([
      'grok-4.7',
      'grok-imagine-image-2.0',
      'grok-voice-transcribe-2.0',
      'grok-tts',
    ]);
    const geminiModels = (await providerModels.list(google.id)).models;
    const nanoBanana = geminiModels.find((model) => model.id === 'gemini-nano-banana-3');
    const geminiTranscriber = geminiModels.find((model) => model.id === 'gemini-transcribe-1');
    const groqModels = (await providerModels.list(groq.id)).models;

    expect(nanoBanana).toBeDefined();
    expect(nanoBanana && supportsModelRole(google, nanoBanana, 'audio')).toBe(false);
    expect(geminiTranscriber).toBeDefined();
    expect(geminiTranscriber && supportsModelRole(google, geminiTranscriber, 'audio')).toBe(true);
    expect(groqModels.map((model) => model.id)).toContain('whisper-large-v3-turbo');
    const groqWhisper = groqModels.find((model) => model.id === 'whisper-large-v3-turbo');
    const xaiTranscriber = (await providerModels.list(xai.id)).models.find(
      (model) => model.id === 'grok-voice-transcribe-2.0',
    );
    const xaiSpeech = (await providerModels.list(xai.id)).models.find(
      (model) => model.id === 'grok-tts',
    );
    expect(groqWhisper).toBeDefined();
    expect(groqWhisper && supportsModelRole(groq, groqWhisper, 'audio')).toBe(true);
    expect(xaiTranscriber).toBeDefined();
    expect(xaiTranscriber && supportsModelRole(xai, xaiTranscriber, 'audio')).toBe(true);
    expect(xaiSpeech).toMatchObject({ displayName: 'Grok Text to Speech' });
    expect(xaiSpeech && supportsModelRole(xai, xaiSpeech, 'speech')).toBe(true);
  });

  it('does not list models for a missing or revoked account', async () => {
    const { services, providerModels } = await setup();
    const account = await services.providers.createProvider({
      name: 'OpenAI',
      kind: 'openai',
      secret: 'synthetic-openai-key',
    });

    await services.providers.revokeProvider(account.id);
    await expect(providerModels.list(account.id)).rejects.toThrow('Provider not found');
    await expect(providerModels.list('missing-provider')).rejects.toThrow('Provider not found');
  });
});
