/** Adapt Gemini Live with native text and image messages and voice delegation. */

import type { LiveVoiceInput } from '../protocol.js';
import { liveMessageText } from '../transcript.js';
import {
  analysisContext,
  functionDescription,
  functionName,
  functionParameters,
  greetingInstruction,
  type LiveWire,
  list,
  object,
  transcript,
} from './wire.js';

export function geminiWire(credential: string, input: LiveVoiceInput): LiveWire {
  return {
    url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    headers: { 'x-goog-api-key': credential },
    opening: { realtimeInput: { text: greetingInstruction(input) } },
    setup: {
      setup: {
        model: 'models/gemini-4-live',
        systemInstruction: { parts: [{ text: input.instructions }] },
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voiceId ?? 'Zephyr' } },
            ...(input.language ? { languageCode: input.language } : {}),
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [
          {
            functionDeclarations: [
              {
                name: functionName,
                description: functionDescription,
                parametersJsonSchema: functionParameters,
                behavior: 'NON_BLOCKING',
              },
            ],
          },
        ],
      },
    },
    audio: (data) => ({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=24000' } } }),
    prepareMessage(content, send) {
      const media =
        typeof content === 'string' ? [] : content.filter((part) => part.type !== 'text');
      const image = media[0];
      const text = liveMessageText(content);
      if (!image) return () => send({ realtimeInput: { text } });
      // Ordered content keeps the question and the image in the same turn. Use the chat
      // model for batches, documents and formats outside the Live image path.
      if (
        media.length !== 1 ||
        image.type !== 'image' ||
        !['image/jpeg', 'image/png'].includes(image.mediaType) ||
        image.data.length > 1_000_000
      )
        return;
      return () =>
        send({
          clientContent: {
            turnComplete: true,
            turns: [
              {
                role: 'user',
                parts: [
                  { inlineData: { data: image.data, mimeType: image.mediaType } },
                  { text: text || 'Please describe this image aloud.' },
                ],
              },
            ],
          },
        });
    },
    speakResult(text, send) {
      send({ realtimeInput: { text: analysisContext(text) } });
    },
    async receive(event, send, ready) {
      if ('setupComplete' in event) ready();
      const server = object(event.serverContent);
      if (server.interrupted === true) input.emit({ type: 'interrupt' });
      for (const part of list(object(server.modelTurn).parts)) {
        const data = object(part.inlineData).data;
        if (typeof data === 'string') input.emit({ type: 'audio', data });
      }
      transcript(input, 'user', object(server.inputTranscription).text, true);
      transcript(input, 'assistant', object(server.outputTranscription).text, true);
      for (const call of list(object(event.toolCall).functionCalls)) {
        if (call.name !== functionName || typeof call.id !== 'string') continue;
        const { task } = object(call.args);
        const result =
          typeof task === 'string' ? await input.delegate(task) : 'Provide the caller’s request.';
        send({
          toolResponse: {
            functionResponses: [{ id: call.id, name: call.name, response: { result } }],
          },
        });
      }
    },
  };
}
