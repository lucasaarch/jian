/** Adapt the OpenAI Live socket, including caller transcripts and client delegation. */
import { randomUUID } from 'node:crypto';
import type { LiveVoiceInput } from '../protocol.js';
import { liveMessageText } from '../transcript.js';
import {
  analysisContext,
  greetingInstruction,
  type LiveWire,
  object,
  type Send,
  transcript,
} from './wire.js';

function commentary(content: string, delegationId: string | null = null) {
  return {
    type: 'session.commentary.append',
    event_id: randomUUID(),
    delegation_id: delegationId,
    content,
  };
}

function appendForSpeech(context: string, cue: string, send: Send) {
  // The API caps each context event at 500 tokens. UTF-8 bytes are a conservative bound.
  if (Buffer.byteLength(context) <= 500) {
    send(commentary(context));
    return;
  }
  const append = (content: string) =>
    send({
      type: 'session.thinking.append',
      event_id: randomUUID(),
      delegation_id: null,
      content,
    });
  let part = '';
  for (const character of context) {
    if (Buffer.byteLength(part + character) > 500) {
      append(part);
      part = '';
    }
    part += character;
  }
  append(part);
  send(commentary(cue));
}

export function openAiWire(credential: string, input: LiveVoiceInput): LiveWire {
  let caller = '';
  let previous = '';
  let latestTranscript = 0;
  let delegatedTranscript = -1;
  let speaking = false;
  let hadOutput = false;
  return {
    url: 'wss://api.openai.com/v1/live/sessions',
    headers: { authorization: `Bearer ${credential}` },
    setup: {
      type: 'session.start',
      session: {
        model: 'gpt-live-1.1',
        instructions: input.instructions,
        input: [
          {
            type: 'message',
            role: 'developer',
            content: [{ type: 'input_text', text: greetingInstruction(input) }],
          },
        ],
        audio: {
          format: { type: 'audio/pcm', rate: 24000 },
          output: { voice: input.voiceId ?? 'marin' },
        },
        delegation: { type: 'client', acknowledgement_delay_ms: 800 },
      },
    },
    audio: (audio) => ({ type: 'session.input_audio.append', audio }),
    prepareMessage(content, send) {
      if (typeof content !== 'string' && content.some((part) => part.type !== 'text')) return;
      const text = liveMessageText(content);
      const context = `The caller typed the following user message. Respond to it aloud, as a request from the caller: ${JSON.stringify(text)}`;
      return () => {
        caller = text;
        previous = '';
        hadOutput = true;
        latestTranscript++;
        appendForSpeech(
          context,
          'Answer the typed user message in the preceding context aloud.',
          send,
        );
      };
    },
    speakResult(text, send) {
      appendForSpeech(
        analysisContext(text),
        'Explain the completed analysis in the preceding context aloud.',
        send,
      );
    },
    async receive(event, send, ready) {
      if (event.type === 'session.started') ready();
      if (event.type === 'session.output_audio.delta' && typeof event.delta === 'string') {
        speaking = true;
        hadOutput = true;
        input.emit({ type: 'audio', data: event.delta });
      }
      if (event.type === 'session.output_transcript.delta')
        transcript(input, 'assistant', event.delta, true, event.start_ms);
      if (event.type === 'session.input_transcript.delta' && typeof event.delta === 'string') {
        latestTranscript++;
        if (speaking) {
          speaking = false;
          input.emit({ type: 'interrupt' });
        }
        if (hadOutput) {
          if (caller.trim()) previous = caller;
          caller = '';
          hadOutput = false;
        }
        caller = (caller + event.delta).slice(-12_000);
        transcript(input, 'user', event.delta, true, event.start_ms);
      }
      if (event.type !== 'session.delegation.created') return;
      const { id, target } = object(event.delegation);
      if (target !== 'client' || typeof id !== 'string') return;
      const task = caller.trim() || previous;
      const canDelegate = task && latestTranscript !== delegatedTranscript;
      delegatedTranscript = latestTranscript;
      const content = canDelegate
        ? await input.delegate(task)
        : 'Ask the caller what they need help with, or wait for the current request to finish.';
      send(commentary(content, id));
    },
  };
}
