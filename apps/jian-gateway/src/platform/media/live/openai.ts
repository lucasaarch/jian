import { randomUUID } from 'node:crypto';
import type { LiveVoiceInput } from '../../../core/media/live-conversation.js';
import { greetingInstruction, type LiveWire, object, transcript } from './wire.js';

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
      send({
        type: 'session.commentary.append',
        event_id: randomUUID(),
        delegation_id: id,
        content,
      });
    },
  };
}
