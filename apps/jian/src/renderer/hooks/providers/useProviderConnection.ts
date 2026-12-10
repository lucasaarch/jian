import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { ProviderChoice } from '../../lib/providers/catalog';
import type { ConnectionMode } from '../../lib/providers/connection';
import { connectProvider } from '../../queries/providers';
import { useDeviceVerification } from './useDeviceVerification';

export function useProviderConnection({
  provider,
  gatewayId,
  busy,
  setBusy,
  onOpenChange,
}: {
  provider: ProviderChoice;
  gatewayId: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const [mode, setMode] = useState<ConnectionMode>('api');
  const [error, setError] = useState('');
  const [hasCredential, setHasCredential] = useState(false);
  const [hasAddress, setHasAddress] = useState(false);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const verification = useDeviceVerification(gatewayId, close);
  const isChatGpt = mode === 'chatgpt';
  const needsAddress = provider.id === 'openai-compatible';
  const canConnect = isChatGpt
    ? !verification.login || verification.canRestart
    : hasCredential && (!needsAddress || hasAddress);

  function changeMode(next: ConnectionMode) {
    if (busy || next === mode) return;
    setMode(next);
    setHasCredential(false);
    setError('');
    verification.clear();
  }

  async function submit(element: HTMLFormElement) {
    if (!canConnect || busy) return;
    const form = new FormData(element);
    setError('');
    setBusy(true);
    try {
      if (mode === 'chatgpt') {
        await verification.start();
        return;
      }
      await connectProvider(client, gatewayId, {
        provider: provider.id,
        mode,
        credential: String(form.get('credential') ?? '').trim(),
        label: String(form.get('label') ?? '').trim() || undefined,
        baseUrl: needsAddress ? String(form.get('baseUrl') ?? '').trim() : undefined,
      });
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The provider could not be connected.');
    } finally {
      setBusy(false);
    }
  }

  return {
    mode,
    error,
    verification,
    canConnect,
    isChatGpt,
    needsAddress,
    close,
    changeMode,
    setHasCredential,
    setHasAddress,
    submit,
  };
}
