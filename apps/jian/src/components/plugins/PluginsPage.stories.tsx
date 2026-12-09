import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as marketplaceApi from '../../platform/marketplacesApi';
import * as mcp from '../../platform/mcpApi';
import { openLink } from '../../platform/openExternalUrl';
import * as api from '../../platform/pluginsApi';
import { mcpServer } from '../../storybook/mcp';
import { PageRoom, refusal, withoutAnimations } from '../../storybook/settings';
import { PluginsPage } from './PluginsPage';

let gateways = 0;
let held: ConnectorAccountView[] = [];
let finishPluginLoad: (() => void) | undefined;
let finishAccountLoad: (() => void) | undefined;

const github: PluginView = {
  id: 'github',
  name: 'GitHub',
  description: 'Repositories, issues and pull requests for every agent.',
  connectMode: 'fields',
  tools: [
    { name: 'list_pulls', description: "Lists a repository's pull requests.", readOnly: true },
    { name: 'merge_pull', description: 'Merges a pull request.', readOnly: false },
  ],
  connectFields: [
    {
      key: 'token',
      label: 'Personal access token',
      secret: true,
      optional: false,
      help: 'Make one with access to the repositories agents may use.',
      helpUrl: 'https://github.com/settings/personal-access-tokens/new',
    },
  ],
  skills: [],
};

/** A plugin with nothing to fill in: it signs in on its service's page. */
const linear: PluginView = {
  id: 'linear',
  name: 'Linear',
  description: 'Issues, projects and cycles for every agent.',
  connectMode: 'browser',
  tools: [{ name: 'list_issues', description: 'Lists issues.', readOnly: true }],
  connectFields: [],
  skills: [],
};

/** The plugin MCP servers are accounts of: added with their own form, never listed. */
const mcpPlugin: PluginView = {
  id: 'mcp',
  name: 'MCP',
  description: 'Servers that give agents more tools.',
  connectMode: 'fields',
  tools: [],
  connectFields: [],
  skills: [],
};

const account = (extra: Partial<ConnectorAccountView> = {}): ConnectorAccountView => ({
  id: 'account-github',
  plugin: 'github',
  kind: 'token',
  name: 'octo-fixture',
  scope: { type: 'shared' },
  state: 'active',
  overrides: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});

const meta = {
  title: 'Components/Plugins/Plugins Page',
  component: PluginsPage,
  args: { gatewayUrl: '' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://plugins-${gateways}.test`;
    held = [];
    mocked(api.listPlugins).mockResolvedValue({ items: [github, linear, mcpPlugin] });
    mocked(api.listPluginAccounts).mockImplementation(async () => held);
    mocked(marketplaceApi.listMarketplaces).mockResolvedValue({ available: true, items: [] });
    mocked(marketplaceApi.listPluginInstalls).mockResolvedValue({ items: [] });
    mocked(mcp.listMcpServers).mockResolvedValue([]);
    mocked(api.startPluginConnect).mockReset();
    mocked(api.startPluginConnect).mockResolvedValue({
      openUrl: 'https://linear.app/oauth/authorize?state=ref-linear',
      accountRef: 'ref-linear',
    });
    mocked(openLink).mockReset();
    mocked(openLink).mockResolvedValue();
    mocked(api.connectPlugin).mockReset();
    mocked(api.connectPlugin).mockImplementation(async () => {
      held = [account()];
      return held[0] as ConnectorAccountView;
    });
    mocked(api.disconnectPlugin).mockReset();
    mocked(api.disconnectPlugin).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
    mocked(api.renamePluginAccount).mockReset();
    mocked(api.renamePluginAccount).mockImplementation(async (_url, id, name) => {
      const updated = account({ id, name });
      held = held.map((one) => (one.id === id ? updated : one));
      return updated;
    });
    // The list fades in once it is read; what is checked is what it says, so it is there at once.
    return withoutAnimations();
  },
} satisfies Meta<typeof PluginsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  beforeEach: () => {
    finishPluginLoad = undefined;
    finishAccountLoad = undefined;
    mocked(api.listPlugins).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finishPluginLoad = resolve;
      });
      return { items: [] };
    });
    mocked(api.listPluginAccounts).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finishAccountLoad = resolve;
      });
      return [];
    });
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('status', { name: 'Loading plugins' })).toBeVisible();
    await waitFor(() => {
      expect(finishPluginLoad).toBeDefined();
      expect(finishAccountLoad).toBeDefined();
    });
    finishPluginLoad?.();
    finishAccountLoad?.();
    await expect(await canvas.findByText('This gateway offers no plugin.')).toBeVisible();
  },
};

/** The official plugins stay in their category group regardless of connection state. */
export const Available: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Developer Tools' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(screen.queryByRole('heading', { name: 'Installed' })).toBeNull();
    await expect(screen.queryByRole('heading', { name: 'Available' })).toBeNull();
  },
};

export const Connected: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Developer Tools' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(screen.queryByRole('heading', { name: 'Installed' })).toBeNull();
    await expect(screen.queryByRole('heading', { name: 'Available' })).toBeNull();
    await expect(screen.queryByText('Connected', { selector: 'span' })).toBeNull();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(api.listPlugins).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    const said = await screen.findByText('the gateway is away', undefined, { timeout: 4000 });
    await expect(said).toBeVisible();
  },
};

export const Searches: Story = {
  play: async () => {
    await screen.findByText('GitHub');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search plugins' }), 'zzz');
    await expect(await screen.findByText('No plugin matches.')).toBeVisible();
  },
};

/** Its page lists the tools every agent gets, and asks for the token and nothing about agents. */
export const ShowsItsTools: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    await expect(await screen.findByRole('heading', { name: 'GitHub' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /GitHub App/ }));
    const dialog = await screen.findByRole('dialog', { name: 'GitHub App' });
    await userEvent.type(
      within(dialog).getByRole('searchbox', { name: 'Search tools' }),
      'list_pulls',
    );
    await expect(await within(dialog).findByText('list_pulls')).toBeVisible();
    await expect(within(dialog).queryByText('merge_pull')).toBeNull();
    await expect(screen.queryByRole('button', { name: /only some/i })).toBeNull();
  },
};

export const Connects: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect GitHub' });
    await userEvent.type(
      within(dialog).getByLabelText('Personal access token'),
      'ghp_synthetic-token{Enter}',
    );
    await waitFor(() =>
      expect(api.connectPlugin).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ id: 'github', name: 'GitHub' }),
        { token: 'ghp_synthetic-token' },
      ),
    );
    await expect(await screen.findByText('octo-fixture')).toBeVisible();
    await expect(screen.queryByRole('dialog', { name: 'Connect GitHub' })).toBeNull();
  },
};

/** GitHub refused the token: the page says why and stays open. */
export const Refused: Story = {
  beforeEach: () => {
    mocked(api.connectPlugin).mockRejectedValue(
      refusal(400, 'GitHub answered 401: Bad credentials'),
    );
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect GitHub' });
    await userEvent.type(
      within(dialog).getByLabelText('Personal access token'),
      'ghp_wrong{Enter}',
    );
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent('Bad credentials');
  },
};

export const Disconnects: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const list = await screen.findByRole('list', { name: 'Connected accounts list' });
    await expect(within(list).getByText('Personal')).toBeVisible();
    const more = within(list).getByRole('button', { name: 'More actions for octo-fixture' });
    await userEvent.hover(more);
    await userEvent.click(more);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));
    const ask = await screen.findByRole('dialog', { name: 'Disconnect GitHub?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() =>
      expect(api.disconnectPlugin).toHaveBeenCalledWith(args.gatewayUrl, 'account-github'),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Installed' })).toBeNull());
  },
};

export const RenamesAccount: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const list = await screen.findByRole('list', { name: 'Connected accounts list' });
    const more = within(list).getByRole('button', { name: 'More actions for octo-fixture' });
    await userEvent.hover(more);
    await userEvent.click(more);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename account' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Jian fixtures');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() =>
      expect(api.renamePluginAccount).toHaveBeenCalledWith(
        args.gatewayUrl,
        'account-github',
        'Jian fixtures',
      ),
    );
    await expect(await screen.findByText('Jian fixtures')).toBeVisible();
  },
};

/** An account made for some agents only does not turn the plugin on for every agent. */
export const AccountsForSomeAgentsDoNotCount: Story = {
  beforeEach: () => {
    held = [account({ id: 'some', scope: { type: 'agents', agents: ['a'] } })];
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Available' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(screen.queryByRole('region', { name: 'Installed' })).toBeNull();
  },
};

/** Every native plugin is listed, one with nothing to fill in too; the MCP plugin is not. */
export const EveryNativePluginIsListed: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Available' });
    await expect(within(group).getByText('Linear')).toBeVisible();
    await expect(within(group).queryByText('MCP')).toBeNull();
  },
};

/**
 * Linear signs in on its own page: Connect opens it in the browser, the plugin page waits while
 * the person approves there, and shows the new account once the gateway finishes it.
 */
export const LinearConnects: Story = {
  beforeEach: () => {
    mocked(api.startPluginConnect).mockImplementation(async () => {
      held = [account({ id: 'account-linear', plugin: 'linear', name: 'Linear' })];
      return {
        openUrl: 'https://linear.app/oauth/authorize?state=ref-linear',
        accountRef: 'ref-linear',
      };
    });
  },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    await expect(await screen.findByRole('heading', { name: 'Linear' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(api.startPluginConnect).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ id: 'linear', name: 'Linear' }),
        {},
      ),
    );
    await expect(openLink).toHaveBeenCalledWith(
      'https://linear.app/oauth/authorize?state=ref-linear',
    );
    await expect(await screen.findByRole('status')).toHaveTextContent('Finish in your browser');
    await expect(screen.queryByRole('textbox')).toBeNull();
    await expect(
      await screen.findByRole('heading', { name: 'Connected Accounts (1)' }),
    ).toBeVisible();
    await expect(await screen.findByText('Connected as')).toBeVisible();
    await expect(screen.getByRole('heading', { name: 'Linear' })).toBeVisible();
  },
};

/** The gateway refuses to start the browser flow: the page says why and remains open. */
export const LinearRefused: Story = {
  beforeEach: () => {
    mocked(api.startPluginConnect).mockRejectedValue(refusal(503, 'relay not configured'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await expect(await screen.findByRole('alert')).toHaveTextContent('relay not configured');
    await expect(screen.getByRole('heading', { name: 'Linear' })).toBeVisible();
  },
};

/** Cancel stops waiting without leaving the plugin page. */
export const LinearWaitIsCancelled: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await screen.findByRole('status');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(screen.getByRole('heading', { name: 'Linear' })).toBeVisible();
    await expect(screen.queryByRole('status')).toBeNull();
  },
};

/** The + at the right of the search adds an MCP server, with the form of a server. */
export const AddMenu: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New Plugin' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add MCP server' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an MCP server' });
    await waitFor(() =>
      expect(within(dialog).getByRole('textbox', { name: 'Address' })).toBeVisible(),
    );
  },
};

/** All workspace MCP servers appear in the MCP tab. */
export const McpServerInstalled: Story = {
  beforeEach: () => {
    held = [account()];
    mocked(mcp.listMcpServers).mockResolvedValue([
      mcpServer(),
      mcpServer({ id: 'account-notes', name: 'Notes' }),
    ]);
  },
  play: async () => {
    const tab = await screen.findByRole('tab', { name: 'MCP' });
    await userEvent.click(tab);
    const group = await screen.findByRole('region', { name: 'MCP servers' });
    const docs = within(group).getByRole('button', { name: /^Docs/ });
    await expect(within(docs).getByText('MCP server')).toBeVisible();
    await expect(docs.querySelector('svg.lucide-server')).not.toBeNull();
    await expect(within(group).getByRole('button', { name: /^Notes/ })).toBeVisible();
  },
};

/** Opened from its place, an MCP server shows how it is reached and what may be done to it. */
export const OpensAnMcpServer: Story = {
  args: { plugin: 'mcp:account-docs' },
  beforeEach: () => {
    mocked(mcp.listMcpServers).mockResolvedValue([mcpServer({ auth: 'oauth' })]);
  },
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: 'Docs' });
    await expect(within(dialog).getByText(/mcp\.example\.com/)).toBeVisible();
    await expect(within(dialog).getByText('3 tools')).toBeVisible();
    for (const name of ['Edit', 'Sign in', 'Delete'])
      await expect(within(dialog).getByRole('button', { name })).toBeVisible();
  },
};
