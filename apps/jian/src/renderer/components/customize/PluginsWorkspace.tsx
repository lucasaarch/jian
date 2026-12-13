import { useState } from 'react';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { Segmented } from '../ui/Segmented';
import { MarketplacePage } from './MarketplacePage';
import { OfficialPlugins } from './OfficialPlugins';
import { PluginsPage } from './PluginsPage';

type PluginSection = 'official' | 'marketplace' | 'mcp';

const options: { label: string; value: PluginSection }[] = [
  { label: 'Official', value: 'official' },
  { label: 'Marketplace', value: 'marketplace' },
  { label: 'MCP servers', value: 'mcp' },
];

export function PluginsWorkspace({
  gateways,
  onImport,
}: {
  gateways: readonly GatewayConnection[];
  onImport: () => void;
}) {
  const [section, setSection] = useState<PluginSection>('official');
  const local = gateways.some(({ id }) => id === LOCAL_GATEWAY_ID);
  return (
    <>
      <div className="relative z-10 flex shrink-0 justify-center px-6 pt-3">
        <Segmented label="Plugin source" value={section} options={options} onChange={setSection} />
      </div>
      {section === 'marketplace' ? (
        <MarketplacePage gateways={gateways} />
      ) : section === 'mcp' ? (
        <PluginsPage local={local} onImport={onImport} />
      ) : local ? (
        <OfficialPlugins />
      ) : (
        <Page title="Plugins">
          <Card>Connect the local Jian gateway to manage official plugins.</Card>
        </Page>
      )}
    </>
  );
}
