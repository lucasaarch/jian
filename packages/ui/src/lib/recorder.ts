'use client';

import { MAX_MEDIA_BYTES } from '@jian/contracts';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

const formats = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
type Take = {
  key: string | undefined;
  recorder?: MediaRecorder;
  stream?: MediaStream;
  finishing?: boolean;
};

function release(take: Take) {
  const recorder = take.recorder;
  if (recorder) {
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
    if (recorder.state !== 'inactive') recorder.stop();
  }
  for (const track of take.stream?.getTracks() ?? []) track.stop();
}

/** A permission request can outlive the draft, or even be granted after a later take. */
export function useRecorder(
  key: string | undefined,
  onFile: (file: File) => void,
  onError: (detail: string) => void,
) {
  const current = useRef<Take | null>(null);
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'recording' | 'finishing'>('idle');
  const callbacks = useRef({ onFile, onError });
  callbacks.current = { onFile, onError };

  const cancel = useCallback(() => {
    const take = current.current;
    current.current = null;
    if (take) release(take);
    setPhase('idle');
  }, []);

  useLayoutEffect(() => {
    // A draft change invalidates both pending permission and late data events.
    if (!current.current) setPhase('idle');
    return () => {
      const take = current.current;
      if (!take || take.key !== key) return;
      current.current = null;
      release(take);
    };
  }, [key]);

  const start = async () => {
    if (current.current) return;
    const mimeType =
      typeof MediaRecorder !== 'undefined' &&
      formats.find((type) => MediaRecorder.isTypeSupported(type));
    if (!navigator.mediaDevices?.getUserMedia || !mimeType) {
      onError('Voice notes need a supported browser and a secure connection.');
      return;
    }
    const take: Take = { key };
    current.current = take;
    setPhase('requesting');
    const fail = (detail: string) => {
      if (take !== current.current) return;
      cancel();
      callbacks.current.onError(detail);
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      take.stream = stream;
      if (take !== current.current) return release(take);
      const recorder = new MediaRecorder(stream, { mimeType });
      take.recorder = recorder;
      const chunks: Blob[] = [];
      let bytes = 0;
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size;
        if (bytes > MAX_MEDIA_BYTES)
          return fail('This recording is too large. Try a shorter voice note.');
        if (data.size) chunks.push(data);
      };
      recorder.onerror = () =>
        fail('Recording was interrupted. Check your microphone and try again.');
      recorder.onstop = () => {
        if (take !== current.current) return;
        if (!bytes) return fail('No audio was recorded. Please try again.');
        const type = (recorder.mimeType || mimeType).split(';')[0];
        const extension = type === 'audio/mp4' ? 'm4a' : type.slice(6);
        cancel();
        callbacks.current.onFile(new File(chunks, `Voice note.${extension}`, { type }));
      };
      recorder.start(250);
      setPhase('recording');
    } catch (error) {
      fail(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Allow microphone access in your browser or system settings, then try again.'
          : 'Check that your microphone is connected and available, then try again.',
      );
    }
  };

  const stop = () => {
    const take = current.current;
    if (!take?.recorder || take.finishing || take.recorder.state === 'inactive') return;
    take.finishing = true;
    setPhase('finishing');
    take.recorder.stop();
    for (const track of take.stream?.getTracks() ?? []) track.stop();
  };

  return { phase, stream: current.current?.stream, start, stop, cancel };
}
