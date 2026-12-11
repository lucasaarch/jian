import { type TranscribeAudioData, transcribeAudio } from '@jian/protocol';
import { gatewayRequest, readJson } from './client';

export async function transcribeAttachment(
  gatewayId: string,
  body: TranscribeAudioData['body'],
  signal: AbortSignal,
) {
  const { text } = await readJson(
    transcribeAudio({
      ...gatewayRequest(gatewayId),
      signal: AbortSignal.any([signal, AbortSignal.timeout(50_000)]),
      body,
    }),
  );
  return text;
}
