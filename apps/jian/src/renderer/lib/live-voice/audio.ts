import captureWorklet from './capture.worklet.js?url&no-inline';

const sampleRate = 24_000;

export function createLiveAudio(signal: AbortSignal) {
  const context = new AudioContext({ sampleRate });
  const resumed = context.resume();
  const playing = new Set<AudioBufferSourceNode>();
  let tracks: MediaStreamTrack[] = [];
  let nextTime = 0;

  function interrupt() {
    for (const source of playing) {
      source.stop();
      source.disconnect();
    }
    playing.clear();
    nextTime = 0;
  }

  signal.addEventListener(
    'abort',
    () => {
      interrupt();
      void context.close().catch(() => {});
    },
    { once: true },
  );

  return {
    async microphone(send: (data: string, level: number) => void, ended: () => void) {
      await resumed;
      signal.throwIfAborted();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      tracks = stream.getAudioTracks();
      const release = () => {
        for (const track of tracks) track.stop();
      };
      if (signal.aborted) release();
      signal.throwIfAborted();
      signal.addEventListener('abort', release, { once: true });
      for (const track of tracks) track.addEventListener('ended', ended, { once: true });
      await context.audioWorklet.addModule(captureWorklet);
      signal.throwIfAborted();
      const source = context.createMediaStreamSource(stream);
      const capture = new AudioWorkletNode(context, 'jian-pcm-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      capture.port.onmessage = ({ data }: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
        if (!signal.aborted)
          send(btoa(String.fromCharCode(...new Uint8Array(data.pcm))), data.level);
      };
      // Keep the worklet in the render graph. Its output is silent.
      source.connect(capture).connect(context.destination);
      signal.addEventListener(
        'abort',
        () => {
          source.disconnect();
          capture.disconnect();
          capture.port.close();
        },
        { once: true },
      );
    },
    setMuted(muted: boolean) {
      for (const track of tracks) track.enabled = !muted;
    },
    play(data: string) {
      if (!data || signal.aborted) return;
      const bytes = atob(data);
      if (bytes.length % 2) return;
      const audio = context.createBuffer(1, bytes.length / 2, sampleRate);
      const samples = audio.getChannelData(0);
      for (let index = 0; index < samples.length; index++) {
        const offset = index * 2;
        const sample = bytes.charCodeAt(offset) | (bytes.charCodeAt(offset + 1) << 8);
        samples[index] = ((sample << 16) >> 16) / 32768;
      }
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      playing.add(source);
      source.onended = () => {
        playing.delete(source);
        source.disconnect();
      };
      nextTime = Math.max(nextTime, context.currentTime + 0.035);
      source.start(nextTime);
      nextTime += audio.duration;
    },
    interrupt,
  };
}
