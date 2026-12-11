import type { GatewaySyncState } from '../../stores/gatewaysStore';

const connectionStatus = {
  connecting: { label: 'Connecting', color: 'bg-muted' },
  connected: { label: 'Connected', color: 'bg-good' },
  offline: { label: 'Offline', color: 'bg-muted' },
  unauthorized: { label: 'Access denied', color: 'bg-bad' },
  unsupported: { label: 'No live sync', color: 'bg-muted' },
} satisfies Record<GatewaySyncState, { label: string; color: string }>;

export function GatewayStatus({ status }: { status: GatewaySyncState }) {
  const { label, color } = connectionStatus[status];
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted">
      <span aria-hidden="true" className={`size-1.5 rounded-full ${color}`} />
      {label}
    </span>
  );
}
