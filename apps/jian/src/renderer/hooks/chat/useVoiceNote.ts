import { useRecorder } from '@jian/ui/recorder';
import { useLayoutEffect, useMemo, useState } from 'react';

export function useVoiceNote(attach: (files: File[]) => void, scope: string) {
  const recorder = useRecorder();
  const [phase, setPhase] = useState<'idle' | 'opening' | 'finishing'>('idle');
  const [error, setError] = useState('');
  const recording = useMemo(() => ({ scope, operation: null as symbol | null }), [scope]);
  const discard = recorder.cancel;
  useLayoutEffect(() => {
    setPhase('idle');
    setError('');
    return () => {
      recording.operation = null;
      discard();
    };
  }, [recording, discard]);

  function cancel() {
    recording.operation = null;
    recorder.cancel();
    setPhase('idle');
  }

  async function start() {
    if (recording.operation || recorder.recording) return;
    const id = Symbol();
    recording.operation = id;
    setError('');
    setPhase('opening');
    try {
      await recorder.start();
    } catch {
      if (recording.operation === id) setError('Allow microphone access to record a voice note.');
    } finally {
      if (recording.operation === id) {
        recording.operation = null;
        setPhase('idle');
      }
    }
  }

  async function finish() {
    if (recording.operation) return;
    const id = Symbol();
    recording.operation = id;
    setPhase('finishing');
    try {
      const audio = await recorder.stop();
      if (recording.operation !== id) return;
      if (!audio?.size) {
        setError('No audio was recorded. Try recording again.');
        return;
      }
      const mimeType = audio.type.split(';')[0];
      const extension =
        mimeType === 'audio/mp4' ? 'm4a' : mimeType === 'audio/ogg' ? 'ogg' : 'webm';
      attach([new File([audio], `Voice note.${extension}`, { type: mimeType })]);
    } catch {
      if (recording.operation === id) setError('Could not finish recording the voice note.');
    } finally {
      if (recording.operation === id) {
        recording.operation = null;
        setPhase('idle');
      }
    }
  }

  return {
    ...recorder,
    busy: phase !== 'idle' || recorder.recording,
    phase,
    error,
    start,
    finish,
    cancel,
  };
}
