import type { LlmStreamEvent } from '@jian/protocol';
import { type EventSourceMessage, EventSourceParserStream } from 'eventsource-parser/stream';
import { ensureSuccess } from './client';

const eventTypes = {
  conversation: true,
  'text-delta': true,
  'tool-call': true,
  'tool-result': true,
  usage: true,
  finish: true,
  error: true,
} satisfies Record<LlmStreamEvent['type'], true>;

function parseEvent(frame: EventSourceMessage): LlmStreamEvent {
  const data: unknown = JSON.parse(frame.data);
  if (
    !frame.event ||
    !Object.hasOwn(eventTypes, frame.event) ||
    !data ||
    typeof data !== 'object' ||
    !('type' in data) ||
    data.type !== frame.event
  ) {
    throw new Error('The gateway returned an invalid stream event.');
  }
  return data as LlmStreamEvent;
}

export async function* readLlmStream(
  request: () => Promise<{ response?: Response; error?: unknown }>,
): AsyncGenerator<LlmStreamEvent> {
  const { body, headers } = ensureSuccess(await request());
  if (!body || headers.get('content-type')?.split(';', 1)[0] !== 'text/event-stream') {
    await body?.cancel().catch(() => {});
    throw new Error('The gateway did not return an event stream.');
  }

  const reader = body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 32 * 1024 * 1024 }))
    .getReader();
  try {
    while (true) {
      const frame = await reader.read();
      if (frame.done) throw new Error('The gateway closed the stream before the turn finished.');

      const event = parseEvent(frame.value);
      yield event;
      if (event.type === 'finish' || event.type === 'error') return;
    }
  } finally {
    // Cancelling also covers consumers that stop reading before a terminal event.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
