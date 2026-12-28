import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { GatewayApi, Profile } from '../../lib/api';
import { AgentCache, type AgentSlices } from '../../test/agent';
import { CapabilitiesPage } from './capabilities-page';

const actions = vi.hoisted(() => ({ api: {} as GatewayApi }));
vi.mock('../../lib/workspace', () => ({
  useActions: () => ({ api: actions.api, mutate: async () => true, busy: false }),
  // A saved choice reloads the workspace; here there is none to reload.
  useRefresh: () => async () => {},
}));

const model = (id: string, output: string[] = ['text'], input: string[] = ['text']) => ({
  id,
  displayName: id,
  contextWindow: 200_000,
  maxOutputTokens: 8192,
  reasoningEfforts: [],
  inputModalities: input,
  outputModalities: output,
  known: true,
});

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  document.body.innerHTML = '';
});

/** Opens one activity's model menu, with Gemini, which also draws, and Anthropic connected. */
async function menu(activity: string, modelDefaults: Record<string, unknown> = {}, occurrence = 0) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const setModelDefaults = vi.fn(async () => ({}));
  actions.api = {
    setModelDefaults,
    webSearch: async () => ({ configured: false }),
    liveCallDefaults: async () => ({ mode: 'ask' }),
  } as unknown as GatewayApi;
  const slices = {
    providerAccounts: [],
    providers: [
      { id: 'google', name: 'Gemini', kind: 'google' },
      { id: 'xai', name: 'xAI', kind: 'xai' },
      { id: 'groq', name: 'GroqCloud', kind: 'groq' },
      { id: 'anthropic', name: 'Anthropic', kind: 'anthropic' },
    ],
    providerModels: {
      xai: {
        providerId: 'xai',
        models: [
          model('grok-tts', ['audio']),
          model('grok-voice-transcribe-2.0', ['text'], ['audio']),
        ],
      },
      groq: {
        providerId: 'groq',
        models: [model('whisper-large-v3-turbo', ['text'], ['audio'])],
      },
      google: {
        providerId: 'google',
        models: [
          model('gemini-3-pro'),
          model('gemini-helium', ['text'], ['text', 'image', 'audio']),
          model('gemini-nano-banana-3', ['image'], ['text', 'image']),
          model('gemini-transcribe-1', ['text'], ['audio']),
          model('gemini-3.8-flash-tts', ['audio']),
          model('gemini-3-pro-image', ['image']),
        ],
      },
      anthropic: { providerId: 'anthropic', models: [model('claude-sonnet-5')] },
    },
    modelDefaults,
  } as unknown as AgentSlices;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <AgentCache profile={{ id: 'profile' } as Profile} slices={slices}>
        <CapabilitiesPage />
      </AgentCache>,
    ),
  );
  await act(async () =>
    document.querySelectorAll<HTMLButtonElement>(`[aria-label="${activity}"]`)[occurrence]?.click(),
  );
  const options = () =>
    [...document.querySelectorAll('[role="option"]')].map(
      (item) => item.textContent?.split(' · ')[0],
    );
  return { options, setModelDefaults };
}

it('lists the models of every connected provider in one menu, and none that only draws', async () => {
  const { options } = await menu('Conversation model');

  expect(options()).toEqual(expect.arrayContaining(['gemini-3-pro', 'claude-sonnet-5']));
  expect(options()).not.toContain('gemini-3-pro-image');
  expect(options()).not.toContain('Off');
});

it('keeps a disabled image choice visible and disables its selector', async () => {
  const { options, setModelDefaults } = await menu('Model', {
    image: { providerId: 'google', modelId: 'gemini-3-pro-image' },
  });

  expect(options()).toEqual(['gemini-nano-banana-3', 'gemini-3-pro-image']);
  expect(document.querySelector<HTMLInputElement>('[aria-label="Search model"]')).not.toBeNull();

  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Turn Image generation model off"]',
      )
      ?.click(),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(setModelDefaults).toHaveBeenCalledWith(expect.objectContaining({ image: 'disabled' }));
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Model"]')).toBeNull();

  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Turn Image generation model on"]',
      )
      ?.click(),
  );
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Model"]')).not.toBeNull();
});

it('saves a learning model independently of the conversation model', async () => {
  const conversation = { providerId: 'google', modelId: 'gemini-3-pro' };
  const { setModelDefaults, options } = await menu('Learning model', { conversation });
  expect(options()).toContain('Conversation model');
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes('claude-sonnet-5'),
  );
  await act(async () => option?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(setModelDefaults).toHaveBeenCalledWith(
    expect.objectContaining({
      conversation,
      learning: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
    }),
  );
});

it('uses one conversation model for new chats and channel replies', async () => {
  const chat = { providerId: 'google', modelId: 'gemini-3-pro' };
  const { setModelDefaults } = await menu('Conversation model', { conversation: chat });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes('claude-sonnet-5'),
  );
  await act(async () => option?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(setModelDefaults).toHaveBeenCalledWith(
    expect.objectContaining({
      conversation: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
      channel: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
    }),
  );
});

it('offers one conversation default and keeps image analysis with its model', async () => {
  await menu('Conversation model');
  const text = document.body.textContent ?? '';

  expect(text).not.toContain('Channels');
  expect(text).not.toContain('AI tools');
  expect(text).toContain('Transcription account');
  expect(text).toContain('Image generation model');
  expect(text).not.toContain('Live Calls');
  expect(text).not.toContain('Image analysis');
  expect(text).toContain('Conversation model');
});

it('offers xAI for voice replies and selects its TTS endpoint', async () => {
  const { options, setModelDefaults } = await menu(
    'Account',
    {
      speech: { providerId: 'google', modelId: 'gemini-3.8-flash-tts' },
    },
    1,
  );

  expect(options()).toEqual(['Gemini', 'xAI']);
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === 'xAI',
  );
  await act(async () => option?.click());
  await vi.waitFor(() =>
    expect(setModelDefaults).toHaveBeenCalledWith(
      expect.objectContaining({
        speech: { providerId: 'xai', modelId: 'grok-tts', voiceName: 'eve' },
      }),
    ),
  );
});

it('keeps channel replies on the updated conversation default', async () => {
  const { setModelDefaults } = await menu('Conversation model', {
    conversation: { providerId: 'google', modelId: 'gemini-3-pro' },
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes('claude-sonnet-5'),
  );
  await act(async () => option?.click());
  await vi.waitFor(() =>
    expect(setModelDefaults).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
        channel: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
      }),
    ),
  );
});

it('restores the saved model when a gateway rejects a change', async () => {
  const { setModelDefaults } = await menu('Conversation model', {
    conversation: { providerId: 'google', modelId: 'gemini-3-pro' },
  });
  setModelDefaults.mockRejectedValueOnce(new Error('Account unavailable'));
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes('claude-sonnet-5'),
  );
  await act(async () => option?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(setModelDefaults).toHaveBeenCalled();
  expect(document.querySelector('[aria-label="Conversation model"]')?.textContent).toContain(
    'gemini-3-pro',
  );
});

it('offers xAI and Gemini for incoming voice notes and saves the transcription endpoint', async () => {
  const { options, setModelDefaults } = await menu('Account', {
    audio: { providerId: 'google', modelId: 'gemini-3.7-flash' },
  });
  expect(options()).toEqual(['Gemini', 'xAI', 'GroqCloud']);
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (el) => el.textContent === 'xAI',
  );
  await act(async () => option?.click());
  await vi.waitFor(() =>
    expect(setModelDefaults).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: { providerId: 'xai', modelId: 'grok-voice-transcribe-2.0' },
      }),
    ),
  );
  expect(document.querySelector('[aria-label="Transcription model"]')?.textContent).toContain(
    'grok-voice-transcribe-2.0',
  );
});

it('excludes image-only Gemini models from the transcription model selector', async () => {
  const { options } = await menu('Transcription model', {
    audio: { providerId: 'google', modelId: 'gemini-helium' },
  });

  expect(options()).toContain('gemini-helium');
  expect(options()).toContain('gemini-transcribe-1');
  expect(options()).not.toContain('gemini-nano-banana-3');
});

it('shows GroqCloud’s transcription model selector when it has only one model', async () => {
  const { options } = await menu('Transcription model', {
    audio: { providerId: 'groq', modelId: 'whisper-large-v3-turbo' },
  });

  expect(options()).toEqual(['whisper-large-v3-turbo']);
});

it('keeps the xAI voice when changing the spoken language', async () => {
  const speech = { providerId: 'xai', modelId: 'grok-tts', voiceName: 'aurora' };
  const { setModelDefaults } = await menu('Spoken language', { speech });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes('Brazilian Portuguese'),
  );
  await act(async () => option?.click());
  await vi.waitFor(() =>
    expect(setModelDefaults).toHaveBeenCalledWith(
      expect.objectContaining({ speech: { ...speech, language: 'pt-BR' } }),
    ),
  );
});
