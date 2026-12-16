import { Worker } from 'node:worker_threads';

type Note = { audio: Uint8Array; seconds: number; waveform: Uint8Array };

export async function voiceNote(bytes: Buffer, mime: string, signal?: AbortSignal) {
  const stop = AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]);
  stop.throwIfAborted();
  const entry = import.meta.url.endsWith('.ts')
    ? './voice-note-worker.ts'
    : './voice-note-worker.js';
  const worker = new Worker(new URL(entry, import.meta.url), { workerData: { bytes, mime } });
  try {
    const note = await new Promise<Note>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Voice encoder stopped.')));
      stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    });
    return {
      ...note,
      audio: Buffer.from(note.audio),
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
    };
  } finally {
    await worker.terminate();
  }
}
