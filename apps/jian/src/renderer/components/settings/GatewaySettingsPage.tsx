import { Server } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { Select } from '../ui/Select';

export function GatewaySettingsPage({
  title,
  intro,
  gateways,
  children,
}: {
  title: string;
  intro?: string;
  gateways: readonly GatewayConnection[];
  children: (gateway: GatewayConnection) => ReactNode;
}) {
  const [chosen, setChosen] = useState<string>();
  const gateway = gateways.find(({ id }) => id === chosen) ?? gateways[0];

  return (
    <Page
      title={title}
      intro={intro}
      titleActions={
        gateways.length > 1 && gateway ? (
          <div className="w-40 max-w-full shrink-0">
            <Select
              look="field"
              compact
              label="Gateway"
              value={gateway.id}
              options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={setChosen}
            />
          </div>
        ) : null
      }
    >
      {gateway ? (
        <div key={gateway.id} className="grid min-w-0 gap-7">
          {children(gateway)}
        </div>
      ) : (
        <EmptyState
          placement="page"
          icon={Server}
          title="No gateway connected"
          description="Connect a gateway to manage its settings."
        />
      )}
    </Page>
  );
}
