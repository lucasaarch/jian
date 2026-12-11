import { useState } from 'react';

export function useMachineAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run(action: () => Promise<unknown>, onSuccess?: () => void) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Try again in a moment.';
      // Electron adds the IPC channel and error class to errors surfaced by the registry.
      setError(message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
      return;
    } finally {
      setBusy(false);
    }
    onSuccess?.();
  }

  return { busy, error, run };
}
