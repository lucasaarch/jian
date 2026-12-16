import type { LlmStreamEvent } from '@jian/protocol';
import type { EventSourceMessage } from 'eventsource-parser/stream';
import { GatewayHttpError } from './errors';
import { readSseFrames } from './sse';

type StreamRequest = (
  signal?: AbortSignal,
  cursor?: string,
) => Promise<{ response?: Response; error?: unknown }>;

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
  steering: true,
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
  request: StreamRequest,
  onCursor?: (cursor: string) => void,
): AsyncGenerator<LlmStreamEvent> {
  for await (const frame of readSseFrames(request, { maxBufferSize: 32 * 1024 * 1024 })) {
    const event = parseEvent(frame);
    if (frame.id && /^[1-9]\d{0,9}$/.test(frame.id)) onCursor?.(frame.id);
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
  let cursor: string | undefined;
  try {
    signal?.throwIfAborted();
    yield* readLlmStream(
      () => request(signal),
      (id) => {
        cursor = id;
      },
    );
    return;
  } catch (error) {
    signal?.throwIfAborted();
    if (!canReconnect(error)) throw error;
  }

  onReconnect?.();
  try {
    yield* readLlmStream(() => reconnect(request, signal, cursor));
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

async function reconnect(request: StreamRequest, signal?: AbortSignal, cursor?: string) {
  const timeout = new AbortController();
  const reconnectSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const deadline = setTimeout(
    () => timeout.abort(new DOMException('The gateway did not reconnect in time.', 'TimeoutError')),
    15_000,
  );
  try {
    // A dead replica can still own a slot for six seconds. Retry admission
    // with the same request ID. Never replay a second interrupted stream.
    for (let retry = 0; ; retry += 1) {
      await waitForReplay(Math.min(250 * 2 ** retry, 1000), reconnectSignal);
      let result: Awaited<ReturnType<StreamRequest>>;
      try {
        result = await request(reconnectSignal, cursor);
      } catch (error) {
        reconnectSignal.throwIfAborted();
        if (!canReconnect(error) || retry >= 9) throw error;
        continue;
      }
      reconnectSignal.throwIfAborted();
      const status = result.response?.status;
      const busy =
        status === 409 &&
        result.error &&
        typeof result.error === 'object' &&
        'error' in result.error &&
        result.error.error === 'This conversation already has a running turn.';
      const unavailable =
        status === 502 ||
        status === 503 ||
        status === 504 ||
        (!result.response && canReconnect(result.error));
      if (retry >= 9 || (!unavailable && !busy)) return result;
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
