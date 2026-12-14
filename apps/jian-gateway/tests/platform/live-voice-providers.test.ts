import { expect, it, vi } from 'vitest';
import type { LiveVoiceInput } from '../../src/core/media/live-conversation.js';
import { geminiWire } from '../../src/platform/media/live/gemini.js';
import { openAiWire } from '../../src/platform/media/live/openai.js';
import type { Message } from '../../src/platform/media/live/wire.js';
import { xaiWire } from '../../src/platform/media/live/xai.js';

const request = 'Check the calendar for Friday.';
const result = 'Friday at 10 a.m. is free.';
const id = 'call_fixture';
const args = { task: request };

function fixture() {
  const sent: Message[] = [];
  const input: LiveVoiceInput = {
    accountId: 'fixture',
    tenantId: 'voice-owner',
    agentName: 'Mira',
    provider: 'openai',
    instructions: 'Use the calendar.',
    signal: new AbortController().signal,
    emit() {},
    async delegate(task) {
      expect(task).toBe(request);
      return result;
    },
  };
  return { input, sent, send: (value: Message) => void sent.push(value), ready() {} };
}

it('passes the caller transcript to the agent when GPT-Live delegates and speaks the result', async () => {
  const { input, sent, send, ready } = fixture();
  const voice = openAiWire('synthetic-key', input);
  for (const delta of ['Check the calendar', ' for Friday.'])
    await voice.receive({ type: 'session.input_transcript.delta', delta }, send, ready);
  await voice.receive(
    { type: 'session.delegation.created', delegation: { id, target: 'client' } },
    send,
    ready,
  );
  expect(sent).toMatchObject([
    { type: 'session.commentary.append', delegation_id: id, content: result },
  ]);
});

it('returns the Grok function result against its original call before asking for speech', async () => {
  const { input, sent, send, ready } = fixture();
  const voice = xaiWire('synthetic-key', input);
  await voice.receive(
    {
      type: 'response.function_call_arguments.done',
      name: 'ask_jian_agent',
      call_id: id,
      arguments: JSON.stringify(args),
    },
    send,
    ready,
  );
  await voice.receive({ type: 'response.done', response: { status: 'completed' } }, send, ready);
  expect(sent).toEqual([
    {
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: id, output: JSON.stringify({ result }) },
    },
    { type: 'response.create' },
  ]);
});

it('answers a Gemini Live tool call with the original function name and identifier', async () => {
  const { input, sent, send, ready } = fixture();
  const voice = geminiWire('synthetic-key', input);
  await voice.receive(
    { toolCall: { functionCalls: [{ id, name: 'ask_jian_agent', args }] } },
    send,
    ready,
  );
  expect(sent).toEqual([
    { toolResponse: { functionResponses: [{ id, name: 'ask_jian_agent', response: { result } }] } },
  ]);
});

it('routes typed requests and images using the capabilities of the active voice session', () => {
  const { input, send, sent } = fixture();
  const openAi = openAiWire('synthetic-key', input);
  const grok = xaiWire('synthetic-key', input);
  const gemini = geminiWire('synthetic-key', input);
  const image = [{ type: 'image' as const, mediaType: 'image/png', data: 'AAAA' }];
  expect(openAi.prepareMessage(image, send)).toBeUndefined();
  expect(grok.prepareMessage(image, send)).toBeUndefined();
  openAi.prepareMessage('What is the schedule?', send)?.();
  grok.prepareMessage('What is the schedule?', send)?.();
  gemini.prepareMessage(image, send)?.();
  expect(sent).toMatchObject([
    {
      type: 'session.commentary.append',
      delegation_id: null,
      content: expect.stringContaining('What is the schedule?'),
    },
    {
      type: 'conversation.item.create',
      item: { role: 'user', content: [{ type: 'input_text', text: 'What is the schedule?' }] },
    },
    { type: 'response.create' },
    {
      clientContent: {
        turnComplete: true,
        turns: [
          {
            parts: [
              { inlineData: { mimeType: 'image/png', data: 'AAAA' } },
              { text: expect.stringContaining('image') },
            ],
          },
        ],
      },
    },
  ]);
});

it('applies the selected voice and language through each live provider startup configuration', () => {
  const { input } = fixture();
  expect(openAiWire('synthetic-key', { ...input, voiceId: 'cedar' }).setup).toMatchObject({
    session: { audio: { output: { voice: 'cedar' } } },
  });
  expect(
    xaiWire('synthetic-key', { ...input, voiceId: 'ara', language: 'pt-BR' }).setup,
  ).toMatchObject({
    session: { voice: 'ara', audio: { input: { transcription: { language_hint: 'pt-BR' } } } },
  });
  expect(
    geminiWire('synthetic-key', { ...input, voiceId: 'Kore', language: 'pt-BR' }).setup,
  ).toMatchObject({
    setup: {
      generationConfig: {
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          languageCode: 'pt-BR',
        },
      },
    },
  });
});

it('requests one localized greeting on connect before sending microphone audio', async () => {
  const sockets: Socket[] = [];
  class Socket extends EventTarget {
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    readyState = Socket.OPEN;
    bufferedAmount = 0;
    sent: Message[] = [];

    constructor() {
      super();
      sockets.push(this);
    }

    send(payload: string) {
      this.sent.push(JSON.parse(payload));
    }

    receive(value: Message) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }));
    }

    close() {
      this.readyState = Socket.CLOSING;
    }
  }

  vi.stubGlobal('WebSocket', Socket);
  try {
    const { LiveVoiceGatewayAdapter } = await import('../../src/platform/media/live/gateway.js');
    const gateway = new LiveVoiceGatewayAdapter({
      providerModelGateway: { audioCredential: async () => 'synthetic-key' },
    });
    for (const [provider, ready] of [
      ['openai', { type: 'session.started' }],
      ['xai', { type: 'session.updated' }],
      ['google', { setupComplete: {} }],
    ] as const) {
      const abort = new AbortController();
      const { input } = fixture();
      const connect = gateway.connect({
        ...input,
        provider,
        language: 'pt-BR',
        signal: abort.signal,
      });
      await Promise.resolve();
      const socket = sockets.at(-1);
      if (!socket) throw new Error('Expected a provider connection.');
      socket.dispatchEvent(new Event('open'));
      socket.receive(ready);
      await connect;
      socket.receive(ready);
      const prompt = expect.stringMatching(
        /one brief phone greeting in Brazilian Portuguese.*exactly this name: "Mira"/,
      );
      if (provider === 'openai') {
        expect(socket.sent).toMatchObject([
          {
            type: 'session.start',
            session: {
              input: [{ role: 'developer', content: [{ type: 'input_text', text: prompt }] }],
            },
          },
        ]);
      } else if (provider === 'xai') {
        expect(socket.sent).toEqual([
          expect.objectContaining({ type: 'session.update' }),
          { type: 'response.create', response: { instructions: prompt } },
        ]);
      } else {
        expect(socket.sent).toEqual([
          expect.objectContaining({ setup: expect.any(Object) }),
          { realtimeInput: { text: prompt } },
        ]);
      }
      abort.abort();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
