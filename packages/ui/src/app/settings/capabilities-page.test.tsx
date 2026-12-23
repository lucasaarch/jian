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

const model = (id: string, output: string[] = ['text']) => ({
  id,
  contextWindow: 200_000,
  maxOutputTokens: 8192,
  reasoningEfforts: [],
  inputModalities: ['text'],
  outputModalities: output,
  known: true,
});

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  document.body.innerHTML = '';
});

/** Opens one activity's model menu, with Gemini, which also draws, and Anthropic connected. */
async function menu(activity: string, modelDefaults: Record<string, unknown> = {}) {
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
      { id: 'anthropic', name: 'Anthropic', kind: 'anthropic' },
    ],
    providerModels: {
      xai: {
        providerId: 'xai',
        models: [model('grok-tts', ['audio']), model('grok-voice-transcribe-2.0')],
      },
      google: {
        providerId: 'google',
        models: [
          model('gemini-3-pro'),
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
    document.querySelector<HTMLButtonElement>(`[aria-label="${activity}"]`)?.click(),
  );
  const options = () =>
    [...document.querySelectorAll('[role="option"]')].map(
      (item) => item.textContent?.split(' · ')[0],
    );
  return { options, setModelDefaults };
}

it('lists the models of every connected provider in one menu, and none that only draws', async () => {
  const { options } = await menu('Channels');

  expect(options()).toEqual(expect.arrayContaining(['gemini-3-pro', 'claude-sonnet-5']));
  expect(options()).not.toContain('gemini-3-pro-image');
  expect(options()).not.toContain('Off');
});

it('offers image generation only where it works, and saves Off as a state of its own', async () => {
  const { options, setModelDefaults } = await menu('Image generation model', { image: null });

  expect(options()).toEqual(['Automatic', 'Off', 'gemini-3-pro-image']);

  const disabled = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === 'Off',
  );
  await act(async () => disabled?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(setModelDefaults).toHaveBeenCalledWith(expect.objectContaining({ image: 'disabled' }));
});

it('saves a capability without touching the model chats start from', async () => {
  const chat = { providerId: 'google', modelId: 'gemini-3-pro' };
  const { setModelDefaults } = await menu('Channels', { conversation: chat });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes('claude-sonnet-5'),
  );
  await act(async () => option?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(setModelDefaults).toHaveBeenCalledWith(
    expect.objectContaining({
      conversation: chat,
      channel: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
    }),
  );
});

it('offers a gateway chat default and keeps image analysis with the conversation model', async () => {
  await menu('Channels');
  const text = document.body.textContent ?? '';

  expect(text).toContain('Channels');
  expect(text).toContain('Transcription account');
  expect(text).toContain('Image generation model');
  expect(text).not.toContain('Image analysis');
  expect(text).toContain('Conversation model');
});

it('saves the new conversation default independently of the channel model', async () => {
  const channel = { providerId: 'google', modelId: 'gemini-3-pro' };
  const { setModelDefaults } = await menu('Conversation model', { channel });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes('claude-sonnet-5'),
  );
  await act(async () => option?.click());
  await vi.waitFor(() =>
    expect(setModelDefaults).toHaveBeenCalledWith(
      expect.objectContaining({
        channel,
        conversation: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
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
  const { options, setModelDefaults } = await menu('Transcription account', { audio: 'disabled' });
  expect(options()).toEqual(['Off', 'Gemini', 'xAI']);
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
