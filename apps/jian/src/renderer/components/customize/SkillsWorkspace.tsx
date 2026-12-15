import { Server } from 'lucide-react';
import { useState } from 'react';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { Select } from '../ui/Select';
import { SkillsPage } from './SkillsPage';

export function SkillsWorkspace({
  gateways,
  onImport,
  initialGatewayId,
}: {
  gateways: readonly GatewayConnection[];
  onImport: () => void;
  initialGatewayId?: string;
}) {
  const [selected, setSelected] = useState(
    () =>
      initialGatewayId ?? gateways.find(({ id }) => id === LOCAL_GATEWAY_ID)?.id ?? gateways[0]?.id,
  );
  const gateway =
    gateways.find(({ id }) => id === selected) ??
    (selected === undefined && gateways.length === 1 ? gateways[0] : undefined);
  const picker =
    gateways.length > 1 || !gateway ? (
      <div className="w-40 shrink-0">
        <Select
          label="Workspace gateway"
          look="field"
          compact
          options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
          value={gateway?.id ?? null}
          onChange={setSelected}
        />
      </div>
    ) : undefined;
  return gateway ? (
    <SkillsPage
      key={gateway.id}
      gatewayId={gateway.id}
      gatewayPicker={picker}
      onImport={gateway.id === LOCAL_GATEWAY_ID ? onImport : undefined}
    />
  ) : (
    <Page title="Skills" toolbar={gateways.length ? picker : undefined}>
      <EmptyState
        placement="page"
        icon={Server}
        title={gateways.length ? 'Choose a gateway' : 'No gateway connected'}
        description={
          gateways.length
            ? 'Select a gateway above to manage its skills.'
            : 'Connect a gateway to manage skills.'
        }
      />
    </Page>
  );
}
