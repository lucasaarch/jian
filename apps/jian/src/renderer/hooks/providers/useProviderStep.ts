import { useMutation } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ProviderChoice } from '../../lib/providers/catalog';
import { activateProviderMutation } from '../../queries/providers';
import { useOverlaySelection } from '../useOverlaySelection';

export function useProviderStep(gatewayId: string, onBusyChange?: (busy: boolean) => void) {
  const dialog = useOverlaySelection<ProviderChoice>();
  const activation = useMutation(activateProviderMutation(gatewayId));
  const locked = Boolean(dialog.selection) || activation.isPending;

  useEffect(() => {
    onBusyChange?.(locked);
    return () => onBusyChange?.(false);
  }, [locked, onBusyChange]);

  return {
    dialog,
    locked,
    error: activation.error,
    activate: activation.mutate,
    connect(choice: ProviderChoice) {
      activation.reset();
      dialog.show(choice);
    },
  };
}
