import { BookOpen } from 'lucide-react';
import { usePluginInstalls } from '../../hooks/useMarketplaces';
import { useMcpServers } from '../../hooks/useMcp';
import { sharedAccount, usePlugins } from '../../hooks/usePlugins';
import { MCP_PREFIX, PLUGIN_INSTALL_PREFIX, pluginPlace, skillPagePlace } from '../../lib/places';
import { LayoutGridPlus } from '../LayoutGridPlus';
import { PluginMark } from '../plugins/PluginMark';
import { SidebarGroup } from './SidebarGroup';
import { SidebarItem } from './SidebarItem';

/** What the agents are given, in the place of the agents: the plugins and the skills. */
export function CustomizeNav({
  gatewayUrl,
  page,
  pluginId,
  onGo,
}: {
  gatewayUrl: string;
  page: 'plugins' | 'skills';
  /** The plugin that is open, if one is: its id, or `mcp:<account>` for an MCP server. */
  pluginId?: string;
  onGo: (place: string) => void;
}) {
  const { plugins, accounts } = usePlugins(gatewayUrl);
  const servers = useMcpServers(gatewayUrl);
  const marketplaceInstalls = usePluginInstalls(gatewayUrl);
  // What the page lists as installed: connected native plugins, then the workspace's MCP servers.
  const installed = [
    ...(plugins.data?.items ?? [])
      .filter(({ id }) => id !== 'mcp' && sharedAccount(accounts.data, id))
      .map(({ id, name }) => ({ key: id, mark: id, name })),
    ...(servers.data ?? []).map(({ id, name }) => ({
      key: `${MCP_PREFIX}${id}`,
      mark: 'mcp',
      name,
    })),
    ...(marketplaceInstalls.data?.items ?? []).map(({ id, display, name }) => ({
      key: `${PLUGIN_INSTALL_PREFIX}${id}`,
      mark: 'marketplace',
      name: display.displayName ?? name,
    })),
  ];
  return (
    <nav
      aria-label="Customize"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      <SidebarGroup title="Customize">
        <SidebarItem
          current={!pluginId && page === 'plugins'}
          icon={LayoutGridPlus}
          onClick={() => onGo(pluginPlace())}
        >
          Plugins
        </SidebarItem>
        <SidebarItem
          current={page === 'skills'}
          icon={BookOpen}
          onClick={() => onGo(skillPagePlace())}
        >
          Skills
        </SidebarItem>
      </SidebarGroup>
      {installed.length > 0 ? (
        <SidebarGroup title="Installed" className="mt-4">
          {installed.map(({ key, mark, name }) => (
            <SidebarItem
              key={key}
              current={key === pluginId}
              onClick={() => onGo(pluginPlace(key))}
            >
              <PluginMark id={mark} size={16} compact />
              <span className="min-w-0 truncate">{name}</span>
            </SidebarItem>
          ))}
        </SidebarGroup>
      ) : null}
    </nav>
  );
}
