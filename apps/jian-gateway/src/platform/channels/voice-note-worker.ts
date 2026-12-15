// Keep the codec and its virtual filesystem off the gateway event loop. This module is
// also executed directly by Node in development, so it has no project-relative imports.
import { parentPort, workerData } from 'node:worker_threads';
import LibAV from '@libav.js/variant-default-cli';
import { MPEGDecoder } from 'mpg123-decoder';

async function decodeMp3(bytes: Uint8Array) {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const { channelData, samplesDecoded, sampleRate } = decoder.decode(bytes);
    const [left, right = left] = channelData;
    if (!samplesDecoded || !left || !right) throw new Error('Invalid speech.');
    const pcm = Buffer.alloc(samplesDecoded * 2);
    for (let i = 0; i < samplesDecoded; i++) {
      const sample = ((left[i] ?? 0) + (right[i] ?? 0)) / 2;
      pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), i * 2);
    }
    const header = Buffer.alloc(44);
    header.write('RIFF');
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
  } finally {
    decoder.free();
  }
}

async function encode({ bytes, mime }: { bytes: Uint8Array; mime: string }) {
  const av = await LibAV.LibAV({ noworker: true });
  const mp3 = mime === 'audio/mpeg' ? await decodeMp3(bytes) : undefined;
  await av.writeFile('speech', mp3 ?? bytes);
  // Bitexact muxing keeps a resend byte-identical. The second output supplies
  // 8 kHz mono samples for WhatsApp's 64 amplitude bars and duration in seconds.
  const status = await av.ffmpeg(
    '-v',
    'quiet',
    '-f',
    'wav',
    '-i',
    'speech',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-c:a',
    'libopus',
    '-b:a',
    '32k',
    '-fflags',
    '+bitexact',
    '-f',
    'ogg',
    'note.ogg',
    '-ac',
    '1',
    '-ar',
    '8000',
    '-c:a',
    'pcm_s16le',
    '-f',
    'wav',
    'samples',
  );
  if (status) throw new Error('Cannot encode voice note.');
  const audio = await av.readFile('note.ogg');
  const wave = Buffer.from(await av.readFile('samples'));
  const data = wave.indexOf('data');
  if (data < 0) throw new Error('Missing waveform.');
  const samples = wave.subarray(data + 8, data + 8 + wave.readUInt32LE(data + 4));
  if (!samples.length || !audio.length) throw new Error('Empty voice note.');
  const peaks = new Uint16Array(64);
  for (let i = 0; i < samples.length; i += 2) {
    const bucket = Math.floor((i * peaks.length) / samples.length);
    peaks[bucket] = Math.max(peaks[bucket] ?? 0, Math.abs(samples.readInt16LE(i)));
  }
  const max = Math.max(1, ...peaks);
  const waveform = Uint8Array.from(peaks, (value) => Math.round((value * 100) / max));
  return { audio, waveform, seconds: Math.max(1, Math.round(samples.length / 16000)) };
}

parentPort?.postMessage(await encode(workerData));
