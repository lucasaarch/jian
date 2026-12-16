/**
 * Own one upstream voice socket. The start request waits for the provider's
 * handshake before reporting readiness. Backpressure, a disconnect or the
 * session abort closes the socket and prevents further writes.
 */

import { mediaCredential } from '#gateway/features/media/generation.js';
import type { LiveVoiceInput } from '../protocol.js';
import type { LiveMessageContent } from '../transcript.js';
import { geminiWire } from './gemini.js';
import { openAiWire } from './openai.js';
import { object } from './wire.js';
import { xaiWire } from './xai.js';

const wireFor = { openai: openAiWire, xai: xaiWire, google: geminiWire };

// Node supports request headers here even though the browser WebSocket type does not.
const NodeWebSocket = WebSocket as unknown as new (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocket;

export async function connectVoiceProvider(input: LiveVoiceInput) {
  const { signal } = input;
  const credential = await mediaCredential(input.tenantId, input.provider, input.accountId);
  signal.throwIfAborted();
  const wire = wireFor[input.provider](credential, input);
  const socket = new NodeWebSocket(wire.url, { headers: wire.headers });
  socket.binaryType = 'arraybuffer';

  let ready = false;
  let closed = false;
  let onReady: () => void;
  let onError: (error: Error) => void;
  const connected = new Promise<void>((resolve, reject) => {
    onReady = resolve;
    onError = reject;
  });
  const timer = setTimeout(() => fail('The voice provider took too long to connect.'), 15_000);
  timer.unref();

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  }

  function fail(message: string) {
    if (closed) return;
    close();
    if (ready) input.emit({ type: 'error', message });
    else onError(new Error(message));
  }

  function abort() {
    close();
    if (!ready) onError(new Error('The voice session ended.'));
  }

  function send(value: Record<string, unknown>) {
    if (closed || socket.readyState !== WebSocket.OPEN) return false;
    const payload = JSON.stringify(value);
    const normalBacklog = 128 * 1024;
    const largeMessage = payload.length > normalBacklog;
    const drainingImage = Date.now() < imageQueuedUntil;
    if (socket.bufferedAmount > (drainingImage ? 1_000_000 + normalBacklog : normalBacklog)) {
      fail('The voice connection is too slow.');
      return false;
    }
    try {
      socket.send(payload);
      if (largeMessage) imageQueuedUntil = Date.now() + 5_000;
      return true;
    } catch {
      fail('Could not send to the voice provider.');
      return false;
    }
  }

  let imageQueuedUntil = 0;

  function notifyFirstSend(onSent: () => void) {
    let notified = false;
    return (value: Record<string, unknown>) => {
      if (!send(value) || notified) return;
      notified = true;
      onSent();
    };
  }

  signal.addEventListener('abort', abort, { once: true });
  socket.addEventListener('open', () => send(wire.setup));
  socket.addEventListener('error', () => fail('Could not connect to the voice provider.'));
  socket.addEventListener('close', () => fail('The voice provider ended the session.'));
  socket.addEventListener('message', ({ data }) => {
    void (async () => {
      if (closed) return;
      const payload =
        data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : String(data);
      if (payload.length > 1_000_000) {
        fail('The voice provider returned an oversized event.');
        return;
      }
      const event = object(JSON.parse(payload));
      if (event.type === 'error' || event.error) {
        fail('The voice provider rejected the request. Check the connected API account.');
        return;
      }
      await wire.receive(event, send, () => {
        if (ready) return;
        if (wire.opening) send(wire.opening);
        if (closed) return;
        clearTimeout(timer);
        ready = true;
        onReady();
      });
    })().catch(() => fail('The voice provider returned an invalid event.'));
  });

  await connected;
  return {
    audio(data: string) {
      // Let an accepted image drain without treating microphone chunks as a slow connection.
      if (Date.now() < imageQueuedUntil && socket.bufferedAmount > 128 * 1024) return;
      send(wire.audio(data));
    },
    prepareMessage: (content: LiveMessageContent, onSent: () => void) =>
      wire.prepareMessage(content, notifyFirstSend(onSent)),
    speakResult: (text: string, onSent: () => void) =>
      wire.speakResult(text, notifyFirstSend(onSent)),
  };
}
