import {
  endLiveVoice,
  type SendLiveVoiceMessageData,
  type StartLiveVoiceData,
  sendLiveVoiceAudio,
  sendLiveVoiceMessage,
} from '@jian/protocol';
import { ensureSuccess, gatewayBaseUrl, gatewayClient, gatewayRequest, readJson } from './client';
import { readSseFrames } from './sse';

export type LiveVoiceStart = StartLiveVoiceData['body'];
export type LiveVoiceProvider = LiveVoiceStart['provider'];

type LiveEvent =
  | { type: 'ready'; sessionId: string }
  | { type: 'audio'; data: string }
  | { type: 'interrupt' }
  | { type: 'working'; active: boolean }
  | { type: 'error'; message: string }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; append?: boolean };

export async function* liveVoiceEvents(
  gatewayId: string,
  body: LiveVoiceStart,
  signal: AbortSignal,
) {
  const request = () =>
    gatewayClient.post({
      baseUrl: gatewayBaseUrl(gatewayId),
      url: '/v1/media/live' satisfies StartLiveVoiceData['url'],
      body,
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      signal,
      parseAs: 'stream',
    });
  for await (const frame of readSseFrames(request, { maxBufferSize: 256 * 1024 })) {
    yield JSON.parse(frame.data) as LiveEvent;
  }
}

export async function sendLiveAudio(
  gatewayId: string,
  sessionId: string,
  frames: string[],
  signal: AbortSignal,
) {
  ensureSuccess(
    await sendLiveVoiceAudio({
      ...gatewayRequest(gatewayId, signal),
      body: { frames },
      path: { sessionId },
    }),
  );
}

export async function endLiveSession(gatewayId: string, sessionId: string) {
  const result = await endLiveVoice({ ...gatewayRequest(gatewayId), path: { sessionId } });
  ensureSuccess(result);
  return result.data?.conversationId;
}

export function sendLiveMessage(
  gatewayId: string,
  sessionId: string,
  body: SendLiveVoiceMessageData['body'],
  signal: AbortSignal,
) {
  return readJson(
    sendLiveVoiceMessage({ ...gatewayRequest(gatewayId, signal), path: { sessionId }, body }),
  );
}
