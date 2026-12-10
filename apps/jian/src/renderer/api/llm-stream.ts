import type { LlmStreamEvent } from '@jian/protocol';
import type { EventSourceMessage } from 'eventsource-parser/stream';
import { readSseFrames } from './sse';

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
  for await (const frame of readSseFrames(request, { maxBufferSize: 32 * 1024 * 1024 })) {
    const event = parseEvent(frame);
    yield event;
    if (event.type === 'finish' || event.type === 'error') return;
  }
  throw new Error('The gateway closed the stream before the turn finished.');
}
