import { useState } from 'react';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../../../shared/desktop';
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
      <Select
        label="Workspace gateway"
        options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
        value={gateway?.id ?? null}
        onChange={setSelected}
      />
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
      <p role="status" className="text-sm text-muted">
        {gateways.length
          ? 'Choose a gateway to manage its skills.'
          : 'Connect a gateway to manage skills.'}
      </p>
    </Page>
  );
}
