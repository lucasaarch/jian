import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import { liveMessageText } from '#gateway/core/media/live-call-history.js';
import type { LiveVoiceInput } from '#gateway/core/media/live-conversation.js';
import {
  analysisContext,
  functionDescription,
  functionName,
  functionParameters,
  greetingInstruction,
  type LiveWire,
  type Message,
  object,
  transcript,
} from './wire.js';

export function xaiWire(credential: string, input: LiveVoiceInput): LiveWire {
  const pending = new Map<string, Message>();
  const queued: Array<() => void> = [];
  let opened = false;
  let responding = false;
  function nextResponse(action: () => void) {
    if (responding) queued.push(action);
    else {
      responding = true;
      action();
    }
  }
  function drain() {
    responding = false;
    const next = queued.shift();
    if (next && !input.signal.aborted) nextResponse(next);
  }
  const locale = input.language;
  const hint =
    locale?.startsWith('pt-') || locale?.startsWith('es-')
      ? locale
      : locale === 'cmn-CN'
        ? 'zh'
        : locale?.split('-')[0];
  return {
    url: 'wss://api.x.ai/v1/realtime?model=grok-voice-3.0',
    headers: { authorization: `Bearer ${credential}` },
    opening: {
      type: 'response.create',
      response: { instructions: greetingInstruction(input) },
    },
    setup: {
      type: 'session.update',
      session: {
        instructions: input.instructions,
        voice: input.voiceId ?? 'eve',
        turn_detection: { type: 'server_vad' },
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            ...(hint ? { transcription: { language_hint: hint } } : {}),
          },
          output: { format: { type: 'audio/pcm', rate: 24000 } },
        },
        tools: [
          {
            type: 'function',
            name: functionName,
            description: functionDescription,
            parameters: functionParameters,
          },
        ],
      },
    },
    audio: (audio) => ({ type: 'input_audio_buffer.append', audio }),
    prepareMessage(content, send) {
      if (typeof content !== 'string' && content.some((part) => part.type !== 'text')) return;
      if (queued.length)
        throw new InvalidChatRequestError('The voice session already has a message waiting.');
      return () =>
        nextResponse(() => {
          send({
            type: 'conversation.item.create',
            item: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: liveMessageText(content) }],
            },
          });
          send({ type: 'response.create' });
        });
    },
    speakResult(text, send) {
      nextResponse(() =>
        send({ type: 'response.create', response: { instructions: analysisContext(text) } }),
      );
    },
    async receive(event, send, ready) {
      if (event.type === 'session.updated' && !opened) {
        opened = true;
        responding = true;
        ready();
      }
      if (event.type === 'response.created') responding = true;
      if (event.type === 'response.output_audio.delta' && typeof event.delta === 'string')
        input.emit({ type: 'audio', data: event.delta });
      if (event.type === 'input_audio_buffer.speech_started') input.emit({ type: 'interrupt' });
      if (event.type === 'conversation.item.input_audio_transcription.completed')
        transcript(input, 'user', event.transcript);
      if (event.type === 'response.output_audio_transcript.done')
        transcript(input, 'assistant', event.transcript);
      if (
        event.type === 'response.function_call_arguments.done' &&
        typeof event.call_id === 'string' &&
        event.name === functionName
      ) {
        pending.set(event.call_id, { ...event, type: 'function_call' });
        return;
      }
      if (event.type !== 'response.done') return;

      // A response can request several calls. Submit all results before asking Grok to speak.
      const response = object(event.response);
      const output = Array.isArray(response.output) ? response.output.map(object) : [];
      for (const item of output) {
        if (
          item.type === 'function_call' &&
          item.name === functionName &&
          typeof item.call_id === 'string'
        )
          pending.set(item.call_id, item);
      }
      const calls = [...pending.values()];
      pending.clear();
      if (response.status === 'cancelled' || response.status === 'failed') {
        drain();
        return;
      }
      for (const item of calls) {
        let task: unknown;
        try {
          task = object(JSON.parse(String(item.arguments))).task;
        } catch {
          // A malformed call can be retried by the model with a fresh call ID.
        }
        const result =
          typeof task === 'string' ? await input.delegate(task) : 'Provide the caller’s request.';
        send({
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: item.call_id,
            output: JSON.stringify({ result }),
          },
        });
      }
      if (calls.length) {
        responding = true;
        send({ type: 'response.create' });
      } else drain();
    },
  };
}
