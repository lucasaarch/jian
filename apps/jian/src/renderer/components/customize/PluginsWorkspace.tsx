import { Plug } from 'lucide-react';
import { useRef, useState } from 'react';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { Select } from '../ui/Select';
import { JianCloudAccount } from './JianCloudAccount';
import { OfficialPlugins } from './OfficialPlugins';
import {
  PluginCatalogToolbar,
  type PluginSection,
  type PluginToolbar,
  pluginIntro,
} from './PluginCatalogToolbar';
import { PluginsPage } from './PluginsPage';

export function PluginsWorkspace({
  gateways,
  onImport,
  agents,
  agentsPending,
  onStartExample,
}: {
  gateways: readonly GatewayConnection[];
  onImport: () => void;
  agents: readonly WorkspaceAgent[];
  agentsPending: boolean;
  onStartExample: (agent: WorkspaceAgent, prompt: string) => void;
}) {
  const [officialGatewayId, setOfficialGatewayId] = useState(LOCAL_GATEWAY_ID);
  const officialGateway = gateways.find(({ id }) => id === officialGatewayId) ?? gateways[0];
  const [section, setSection] = useState<PluginSection>('official');
  const [addingMcp, setAddingMcp] = useState(false);
  const [query, setQuery] = useState('');
  const focusTab = useRef(false);
  const local = gateways.some(({ id }) => id === LOCAL_GATEWAY_ID);
  const browse = (next: PluginSection, keyboard = false) => {
    focusTab.current = keyboard;
    setSection(next);
    setAddingMcp(false);
  };
  const toolbar: PluginToolbar = (props) => (
    <PluginCatalogToolbar
      {...props}
      section={section}
      onSectionChange={browse}
      onActiveTabMount={(node) => {
        if (focusTab.current) {
          focusTab.current = false;
          node.focus();
        }
      }}
      onAddMcp={
        officialGateway
          ? () => {
              browse('mcp');
              setAddingMcp(true);
            }
          : undefined
      }
      onImport={local ? onImport : undefined}
    />
  );
  const gatewaySelector =
    officialGateway && gateways.length > 1 ? (
      <Select
        label="Gateway"
        options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
        value={officialGateway.id}
        onChange={(id) => {
          setAddingMcp(false);
          setOfficialGatewayId(id);
        }}
      />
    ) : undefined;
  if (section === 'mcp') {
    return (
      <PluginsPage
        key={officialGateway?.id}
        gatewayId={officialGateway?.id}
        gatewaySelector={gatewaySelector}
        query={query}
        onQueryChange={setQuery}
        toolbar={toolbar}
        adding={addingMcp}
        onAddingChange={setAddingMcp}
      />
    );
  }
  return officialGateway ? (
    <OfficialPlugins
      key={officialGateway.id}
      gatewayId={officialGateway.id}
      accountControls={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {gatewaySelector}
          <JianCloudAccount key={officialGateway.id} gatewayId={officialGateway.id} />
        </div>
      }
      toolbar={toolbar}
      query={query}
      onQueryChange={setQuery}
      agents={agents.filter(({ gatewayId }) => gatewayId === officialGateway.id)}
      agentsPending={agentsPending}
      onStartExample={onStartExample}
    />
  ) : (
    <Page
      title="Plugins"
      intro={pluginIntro}
      toolbar={toolbar({ query: '', onQueryChange: () => {} })}
    >
      <EmptyState
        placement="page"
        icon={Plug}
        title="Gateway unavailable"
        description="Connect a Jian gateway to manage official plugins."
      />
    </Page>
  );
}
