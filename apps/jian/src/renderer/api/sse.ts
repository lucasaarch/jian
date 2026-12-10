import { type EventSourceMessage, EventSourceParserStream } from 'eventsource-parser/stream';
import { ensureSuccess } from './client';

interface StreamOptions {
  maxBufferSize: number;
  onActivity?: () => void;
}

export async function* readSseFrames(
  request: () => Promise<{ response?: Response; error?: unknown }>,
  options: StreamOptions,
): AsyncGenerator<EventSourceMessage> {
  const { body, headers } = ensureSuccess(await request());
  if (!body || headers.get('content-type')?.split(';', 1)[0] !== 'text/event-stream') {
    await body?.cancel().catch(() => {});
    throw new Error('The gateway did not return an event stream.');
  }

  options.onActivity?.();
  const reader = body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(
      new EventSourceParserStream({
        maxBufferSize: options.maxBufferSize,
        onComment: options.onActivity,
      }),
    )
    .getReader();
  try {
    for (;;) {
      const frame = await reader.read();
      if (frame.done) return;
      options.onActivity?.();
      yield frame.value;
    }
  } finally {
    // Early return releases the original response body as well as the reader.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
