import type { LlmStreamEvent } from '@jian/protocol';
import type { EventSourceMessage } from 'eventsource-parser/stream';
import { GatewayHttpError } from './errors';
import { readSseFrames } from './sse';

type StreamRequest = (signal?: AbortSignal) => Promise<{ response?: Response; error?: unknown }>;

class LlmStreamInterruptedError extends Error {
  constructor(options?: ErrorOptions) {
    super('The gateway closed the stream before the turn finished.', options);
  }
}

const eventTypes = {
  conversation: true,
  'browser-request': true,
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

export async function* readLlmStream(request: StreamRequest): AsyncGenerator<LlmStreamEvent> {
  for await (const frame of readSseFrames(request, { maxBufferSize: 32 * 1024 * 1024 })) {
    const event = parseEvent(frame);
    yield event;
    if (event.type === 'finish' || event.type === 'error') return;
  }
  throw new LlmStreamInterruptedError();
}

export async function* readResumableLlmStream(
  request: StreamRequest,
  signal?: AbortSignal,
  onReconnect?: () => void,
): AsyncGenerator<LlmStreamEvent> {
  try {
    signal?.throwIfAborted();
    yield* readLlmStream(() => request(signal));
    return;
  } catch (error) {
    signal?.throwIfAborted();
    if (!canReconnect(error)) throw error;
  }

  onReconnect?.();
  try {
    yield* readLlmStream(() => reconnect(request, signal));
  } catch (error) {
    signal?.throwIfAborted();
    // A transport abort can also come from Electron switching the gateway connection.
    if (error instanceof Error && error.name === 'AbortError') {
      throw new LlmStreamInterruptedError({ cause: error });
    }
    throw error;
  }
}

function canReconnect(error: unknown) {
  return (
    error instanceof LlmStreamInterruptedError ||
    error instanceof TypeError ||
    (error instanceof DOMException && ['AbortError', 'NetworkError'].includes(error.name)) ||
    (error instanceof GatewayHttpError && [502, 503, 504].includes(error.status))
  );
}

async function reconnect(request: StreamRequest, signal?: AbortSignal) {
  const timeout = new AbortController();
  const reconnectSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const deadline = setTimeout(
    () => timeout.abort(new DOMException('The gateway did not reconnect in time.', 'TimeoutError')),
    15_000,
  );
  try {
    for (let retry = 0; ; retry += 1) {
      await waitForReplay(250 * 2 ** retry, reconnectSignal);
      const result = await request(reconnectSignal);
      reconnectSignal.throwIfAborted();
      // The previous attempt can still be releasing its lease after the client disconnects.
      if (
        retry === 3 ||
        result.response?.status !== 409 ||
        !result.error ||
        typeof result.error !== 'object' ||
        !('error' in result.error) ||
        result.error.error !== 'This conversation already has a running turn.'
      ) {
        return result;
      }
    }
  } finally {
    // The deadline bounds admission and is cleared before consuming the resumed stream.
    clearTimeout(deadline);
  }
}

async function waitForReplay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
  signal.throwIfAborted();
}
