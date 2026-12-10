import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ProviderChoice } from '../../lib/providers/catalog';
import { activateProviderMutation } from '../../queries/providers';

export function useProviderStep(gatewayId: string, onBusyChange: (busy: boolean) => void) {
  const [provider, setProvider] = useState<ProviderChoice | null>(null);
  const [open, setOpen] = useState(false);
  const activation = useMutation(activateProviderMutation(gatewayId));
  const locked = open || activation.isPending;

  useEffect(() => {
    onBusyChange(locked);
    return () => onBusyChange(false);
  }, [locked, onBusyChange]);

  return {
    provider,
    open,
    setOpen,
    locked,
    error: activation.error,
    activate: activation.mutate,
    connect(choice: ProviderChoice) {
      activation.reset();
      setProvider(choice);
      setOpen(true);
    },
  };
}
