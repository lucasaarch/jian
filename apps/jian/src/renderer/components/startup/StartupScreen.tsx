import { RotateCw } from 'lucide-react';
import jianLogo from '../../assets/jian.svg?no-inline';
import type { GatewayConnectionState } from '../../hooks/useGatewayConnection';
import { Button } from '../ui/Button';
import { StatusMark, type StatusMarkStatus } from '../ui/StatusMark';

interface StartupScreenProps {
  gatewayState: GatewayConnectionState;
  onRetry: () => void;
}

export function StartupScreen({ gatewayState, onRetry }: StartupScreenProps) {
  const unavailable = gatewayState === 'unavailable';
  const status: StatusMarkStatus =
    gatewayState === 'connected' ? 'done' : unavailable ? 'failed' : 'running';
  const label =
    gatewayState === 'connected'
      ? 'Gateway connected'
      : unavailable
        ? 'Gateway unavailable'
        : 'Connecting gateway';

  return (
    <section
      aria-busy={gatewayState === 'connecting'}
      aria-label="Starting Jian"
      className="flex flex-col items-center"
    >
      <img alt="Jian" className="size-20 dark:invert" height={80} src={jianLogo} width={80} />
      <div className="mt-7" role="status" aria-live="polite" aria-atomic="true">
        <StatusMark
          status={status}
          label={label}
          color="var(--ink)"
          doneColor="var(--good)"
          errorColor="var(--bad)"
          size={18}
        />
      </div>

      {unavailable ? (
        <Button className="mt-5" size="sm" variant="ghost" onClick={onRetry} type="button">
          <RotateCw aria-hidden="true" className="size-3.5" />
          Retry connection
        </Button>
      ) : null}
    </section>
  );
}
