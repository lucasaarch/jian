import { useState } from 'react';
import type { ProviderChoice } from '../../lib/providers/catalog';
import { Overlay } from '../ui/Overlay';
import { ProviderConnectForm } from './ProviderConnectForm';

export function ProviderConnectDialog({
  open,
  provider,
  anotherAccount,
  gatewayId,
  onOpenChange,
}: {
  open: boolean;
  provider: ProviderChoice;
  anotherAccount: boolean;
  gatewayId: string;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <Overlay
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen || !busy) onOpenChange(nextOpen);
      }}
      title={`Connect ${provider.name}`}
      size="form"
      animation="stepper"
      closeButton={!busy}
    >
      {open ? (
        <ProviderConnectForm
          provider={provider}
          anotherAccount={anotherAccount}
          gatewayId={gatewayId}
          busy={busy}
          setBusy={setBusy}
          onOpenChange={onOpenChange}
        />
      ) : null}
    </Overlay>
  );
}
