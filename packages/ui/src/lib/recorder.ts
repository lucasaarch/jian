'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Containers the gateway accepts, in the order browsers record best: Chrome and Firefox, Safari. */
const formats = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

interface Recording {
  recorder?: MediaRecorder;
  finish?: (audio?: Blob) => void;
  chunks: Blob[];
}

function release(session: Recording) {
  const recorder = session.recorder;
  if (recorder) {
    recorder.onstop = null;
    recorder.ondataavailable = null;
    recorder.onerror = null;
    if (recorder.state !== 'inactive') recorder.stop();
    for (const track of recorder.stream.getTracks()) track.stop();
  }
  session.finish?.();
}

export function useRecorder() {
  const current = useRef<Recording>(null);
  const [recording, setRecording] = useState(false);
  const [stream, setStream] = useState<MediaStream>();

  const clear = useCallback((session: Recording) => {
    if (current.current !== session) return;
    current.current = null;
    release(session);
    setRecording(false);
    setStream(undefined);
  }, []);

  useEffect(
    () => () => {
      const session = current.current;
      current.current = null;
      if (session) release(session);
    },
    [],
  );

  const start = useCallback(async () => {
    if (current.current) return;
    const session: Recording = { chunks: [] };
    current.current = session;
    let microphone: MediaStream | undefined;
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current.current !== session) {
        for (const track of microphone.getTracks()) track.stop();
        return;
      }
      const mimeType = formats.find((format) => MediaRecorder.isTypeSupported(format));
      const recorder = new MediaRecorder(microphone, mimeType ? { mimeType } : undefined);
      session.recorder = recorder;
      recorder.ondataavailable = ({ data }) => {
        if (data.size) session.chunks.push(data);
      };
      recorder.onerror = () => clear(session);
      recorder.onstop = () => {
        if (current.current !== session) return;
        session.finish?.(new Blob(session.chunks, { type: recorder.mimeType }));
        clear(session);
      };
      recorder.start(250);
      setStream(microphone);
      setRecording(true);
    } catch (error) {
      for (const track of microphone?.getTracks() ?? []) track.stop();
      if (current.current !== session) return;
      clear(session);
      throw error;
    }
  }, [clear]);

  const stop = useCallback(async () => {
    const session = current.current;
    if (!session) return;
    const recorder = session.recorder;
    if (!recorder || recorder.state === 'inactive') {
      if (!session.finish) clear(session);
      return;
    }
    return new Promise<Blob | undefined>((resolve) => {
      session.finish = resolve;
      recorder.stop();
    });
  }, [clear]);

  const cancel = useCallback(() => {
    if (current.current) clear(current.current);
  }, [clear]);

  return { recording, stream, start, stop, cancel };
}
