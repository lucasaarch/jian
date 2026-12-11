import { useState } from 'react';
import type { ProviderAccount, ProviderChoice } from '../../lib/providers/catalog';
import { Overlay } from '../ui/Overlay';
import { ProviderConnectForm } from './ProviderConnectForm';

export function ProviderConnectDialog({
  open,
  provider,
  account,
  anotherAccount,
  gatewayId,
  onOpenChange,
  onExitComplete,
}: {
  open: boolean;
  provider: ProviderChoice;
  account?: ProviderAccount;
  anotherAccount: boolean;
  gatewayId: string;
  onOpenChange: (open: boolean) => void;
  onExitComplete?: () => void;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <Overlay
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen || !busy) onOpenChange(nextOpen);
      }}
      title={account ? `Reconnect ${account.label}` : `Connect ${provider.name}`}
      size="form"
      onExitComplete={onExitComplete}
      closeButton={!busy}
    >
      <ProviderConnectForm
        provider={provider}
        account={account}
        anotherAccount={anotherAccount}
        gatewayId={gatewayId}
        busy={busy}
        setBusy={setBusy}
        onOpenChange={onOpenChange}
      />
    </Overlay>
  );
}
