import { BookOpen } from 'lucide-react';
import { usePluginInstalls } from '../../hooks/useMarketplaces';
import { useMcpServers } from '../../hooks/useMcp';
import { sharedAccount, usePlugins } from '../../hooks/usePlugins';
import { MCP_PREFIX, PLUGIN_INSTALL_PREFIX } from '../../lib/places';
import { LayoutGridPlus } from '../LayoutGridPlus';
import { PluginMark } from '../plugins/PluginMark';
import { Item, row } from '../settings/SettingsNav';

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
    ...(servers.data ?? [])
      .filter(({ scope }) => scope.type === 'shared')
      .map(({ id, name }) => ({ key: `${MCP_PREFIX}${id}`, mark: 'mcp', name })),
    ...(marketplaceInstalls.data?.items ?? []).map(({ id, display, name }) => ({
      key: `${PLUGIN_INSTALL_PREFIX}${id}`,
      mark: 'marketplace',
      name: display.displayName ?? name,
    })),
  ];
  const loading =
    plugins.isPending || accounts.isPending || servers.isPending || marketplaceInstalls.isPending;
  return (
    <nav
      aria-label="Customize"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      <h2 className="flex h-7 items-center pl-2.5 text-xs font-normal text-muted">Customize</h2>
      <Item page="plugins" current={pluginId ? '' : page} icon={LayoutGridPlus} onGo={onGo}>
        Plugins
      </Item>
      <Item page="skills" current={page} icon={BookOpen} onGo={onGo}>
        Skills
      </Item>
      <p className="mt-4 flex h-7 items-center pl-2.5 text-xs text-muted">Installed</p>
      {installed.length === 0 && !loading ? (
        <p className="px-2.5 text-sm text-muted">No plugins installed</p>
      ) : null}
      {installed.map(({ key, mark, name }) => (
        <button
          key={key}
          type="button"
          aria-current={key === pluginId ? 'page' : undefined}
          onClick={() => onGo(`plugins/${key}`)}
          className={row}
        >
          <PluginMark id={mark} size={16} compact />
          <span className="min-w-0 truncate">{name}</span>
        </button>
      ))}
    </nav>
  );
}
