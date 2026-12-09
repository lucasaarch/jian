import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent } from 'storybook/test';
import * as marketplaceApi from '../../platform/marketplacesApi';
import * as mcp from '../../platform/mcpApi';
import * as api from '../../platform/pluginsApi';
import { mcpServer } from '../../storybook/mcp';
import { CustomizeNav } from './CustomizeNav';

let gateways = 0;

const github: PluginView = {
  id: 'github',
  name: 'GitHub',
  description: 'Repositories, issues and pull requests for every agent.',
  connectMode: 'fields',
  tools: [],
  connectFields: [
    { key: 'token', label: 'Token', secret: true, optional: false, help: '', helpUrl: '' },
  ],
  skills: [],
};

const account: ConnectorAccountView = {
  id: 'account-github',
  plugin: 'github',
  kind: 'token',
  name: 'octo-fixture',
  scope: { type: 'shared' },
  state: 'active',
  overrides: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Sidebar/Customize Nav',
  component: CustomizeNav,
  args: { gatewayUrl: '', page: 'plugins', onGo: fn() },
  decorators: [
    (Story) => (
      <div className="flex h-80 w-64 flex-col bg-surface text-ink">
        <Story />
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://customize-${gateways}.test`;
    mocked(api.listPlugins).mockResolvedValue({ items: [github] });
    mocked(api.listPluginAccounts).mockResolvedValue([account]);
    mocked(mcp.listMcpServers).mockResolvedValue([]);
    mocked(marketplaceApi.listPluginInstalls).mockResolvedValue({ items: [] });
  },
} satisfies Meta<typeof CustomizeNav>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithInstalledPlugins: Story = {
  play: async ({ args }) => {
    const at = (name: string) => screen.getByRole('button', { name });
    await expect(at('Plugins')).toHaveAttribute('aria-current', 'page');
    await expect(at('Skills')).not.toHaveAttribute('aria-current');
    await userEvent.click(at('Skills'));
    await expect(args.onGo).toHaveBeenLastCalledWith('skills');
    await userEvent.click(at('Plugins'));
    await expect(args.onGo).toHaveBeenLastCalledWith('plugins');
    await userEvent.click(await screen.findByRole('button', { name: 'GitHub' }));
    await expect(args.onGo).toHaveBeenLastCalledWith('plugins/github');
  },
};

export const OnSkills: Story = { args: { page: 'skills' } };

export const OnAPlugin: Story = {
  args: { pluginId: 'github' },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'GitHub' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(screen.getByRole('button', { name: 'Plugins' })).not.toHaveAttribute(
      'aria-current',
    );
  },
};

/**
 * The sidebar shows configured workspace MCP servers alongside connected native plugins.
 */
export const WithMcpServers: Story = {
  beforeEach: () => {
    mocked(api.listPlugins).mockResolvedValue({
      items: [github, { ...github, id: 'linear', name: 'Linear', connectFields: [] }],
    });
    mocked(api.listPluginAccounts).mockResolvedValue([
      account,
      { ...account, id: 'account-linear', plugin: 'linear', name: 'Linear' },
    ]);
    mocked(mcp.listMcpServers).mockResolvedValue([
      mcpServer(),
      mcpServer({ id: 'account-notes', name: 'Notes' }),
    ]);
  },
  play: async ({ args }) => {
    await expect(await screen.findByRole('button', { name: 'Linear' })).toBeVisible();
    const docs = await screen.findByRole('button', { name: 'Docs' });
    await expect(docs.querySelector('svg.lucide-server')).not.toBeNull();
    await expect(await screen.findByRole('button', { name: 'Notes' })).toBeVisible();
    await userEvent.click(docs);
    await expect(args.onGo).toHaveBeenLastCalledWith('plugins/mcp:account-docs');
  },
};

export const OnAnMcpServer: Story = {
  args: { pluginId: 'mcp:account-docs' },
  beforeEach: () => {
    mocked(mcp.listMcpServers).mockResolvedValue([mcpServer()]);
  },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Docs' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  },
};

export const NothingInstalled: Story = {
  beforeEach: () => {
    mocked(api.listPluginAccounts).mockResolvedValue([]);
  },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Plugins' })).toBeVisible();
    await expect(await screen.findByRole('button', { name: 'Skills' })).toBeVisible();
    await expect(screen.queryByText('Installed')).toBeNull();
  },
};
