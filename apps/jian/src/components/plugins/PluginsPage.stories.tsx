import type { ConnectorAccountView, PluginView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as marketplaceApi from '../../platform/marketplacesApi';
import * as mcp from '../../platform/mcpApi';
import { openLink } from '../../platform/openExternalUrl';
import * as api from '../../platform/pluginsApi';
import { mcpServer } from '../../storybook/mcp';
import { closed, PageRoom, refusal, withoutAnimations } from '../../storybook/settings';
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
};

/** A plugin with nothing to fill in: it signs in on its service's page. */
const linear: PluginView = {
  id: 'linear',
  name: 'Linear',
  description: 'Issues, projects and cycles for every agent.',
  connectMode: 'browser',
  tools: [{ name: 'list_issues', description: 'Lists issues.', readOnly: true }],
  connectFields: [],
};

/** The plugin MCP servers are accounts of: added with their own form, never listed. */
const mcpPlugin: PluginView = {
  id: 'mcp',
  name: 'MCP',
  description: 'Servers that give agents more tools.',
  connectMode: 'fields',
  tools: [],
  connectFields: [],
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
    // The person finishes in the browser: the first answer is still pending, the next connected.
    let asked = 0;
    mocked(api.connectStatus).mockReset();
    mocked(api.connectStatus).mockImplementation(async () => {
      asked += 1;
      if (asked === 1) return { state: 'pending' };
      held = [account({ id: 'account-linear', plugin: 'linear', name: 'Linear' })];
      return { state: 'connected', account: held[0] as ConnectorAccountView };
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

/** Not connected yet: GitHub is available, and there is no Installed section. */
export const Available: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Available' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    await expect(screen.queryByRole('region', { name: 'Installed' })).toBeNull();
  },
};

export const Connected: Story = {
  beforeEach: () => {
    held = [account()];
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Installed' });
    await expect(within(group).getByText('Connected', { selector: 'span' })).toBeVisible();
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

/** Its dialog lists the tools every agent gets, and asks for the token and nothing about agents. */
export const ShowsItsTools: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
    await expect(within(dialog).getByText('list_pulls')).toBeVisible();
    await expect(within(dialog).getByText('merge_pull')).toBeVisible();
    await expect(within(dialog).queryByRole('button', { name: /only some/i })).toBeNull();
  },
};

export const Connects: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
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
    // Connected, the dialog says as whom, and asks for no token again.
    await expect(await within(dialog).findByText('octo-fixture')).toBeVisible();
    await expect(within(dialog).queryByLabelText('Personal access token')).toBeNull();
  },
};

/** GitHub refused the token: it is said in the dialog, which stays. */
export const Refused: Story = {
  beforeEach: () => {
    mocked(api.connectPlugin).mockRejectedValue(
      refusal(400, 'GitHub answered 401: Bad credentials'),
    );
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /GitHub/ }));
    const dialog = await screen.findByRole('dialog');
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
    await userEvent.click(
      await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Disconnect' }),
    );
    const ask = await screen.findByRole('dialog', { name: 'Disconnect GitHub?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() =>
      expect(api.disconnectPlugin).toHaveBeenCalledWith(args.gatewayUrl, 'account-github'),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Installed' })).toBeNull());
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
 * Linear signs in on its own page: Connect opens it in the browser, the dialog waits while the
 * person approves there, and closes once the gateway's own page has finished it.
 */
export const LinearConnects: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Linear' });
    await expect(within(dialog).getByText(/opens Linear in your browser/)).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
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
    const login = await screen.findByRole('dialog', { name: 'Sign in to Linear' });
    // The dialog fades in.
    await waitFor(() => expect(within(login).getByRole('status')).toBeVisible());
    await expect(within(login).getByRole('status')).toHaveTextContent(
      'Waiting for you to finish in the browser…',
    );
    await expect(within(login).queryByRole('textbox')).toBeNull();
    await waitFor(() =>
      expect(api.connectStatus).toHaveBeenCalledWith(args.gatewayUrl, 'linear', 'ref-linear'),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 4000 });
    const group = await screen.findByRole('region', { name: 'Installed' });
    await expect(await within(group).findByText('Linear')).toBeVisible();
  },
};

/** It ended without an account in the browser: the dialog says why, and nothing is installed. */
export const LinearFailsInTheBrowser: Story = {
  beforeEach: () => {
    mocked(api.connectStatus).mockResolvedValue({
      state: 'failed',
      message: 'The sign-in was declined or did not finish at the service.',
    });
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Linear' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    const login = await screen.findByRole('dialog', { name: 'Sign in to Linear' });
    await expect(await within(login).findByRole('alert')).toHaveTextContent(/declined/);
    await userEvent.click(within(login).getByRole('button', { name: 'Close' }));
    await closed();
    await expect(screen.queryByRole('region', { name: 'Installed' })).toBeNull();
  },
};

/** Cancel stops waiting: the dialog closes and nothing more is asked. */
export const LinearWaitIsCancelled: Story = {
  beforeEach: () => {
    mocked(api.connectStatus).mockResolvedValue({ state: 'pending' });
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Linear' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    const login = await screen.findByRole('dialog', { name: 'Sign in to Linear' });
    await waitFor(() => expect(api.connectStatus).toHaveBeenCalled());
    await userEvent.click(within(login).getByRole('button', { name: 'Cancel' }));
    await closed();
    const asked = mocked(api.connectStatus).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await expect(mocked(api.connectStatus).mock.calls.length).toBe(asked);
  },
};

/** The gateway refuses to start it: why is said in the dialog, and nothing is opened. */
export const LinearRefused: Story = {
  beforeEach: () => {
    mocked(api.startPluginConnect).mockRejectedValue(refusal(503, 'relay not configured'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /^Linear/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Linear' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'relay not configured',
    );
    await expect(openLink).not.toHaveBeenCalled();
  },
};

/** The + at the right of the search adds an MCP server, with the form of a server. */
export const AddMenu: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add MCP server' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an MCP server' });
    await waitFor(() =>
      expect(within(dialog).getByRole('textbox', { name: 'Address' })).toBeVisible(),
    );
  },
};

/** The + is named by the app's tooltip when the pointer rests on it. */
export const AddMenuTooltip: Story = {
  play: async () => {
    await userEvent.hover(await screen.findByRole('button', { name: 'Add' }));
    await expect(await screen.findByRole('tooltip')).toHaveTextContent('Add');
  },
};

/** An MCP server of the workspace is installed beside the native plugins, with its own mark. */
export const McpServerInstalled: Story = {
  beforeEach: () => {
    held = [account()];
    mocked(mcp.listMcpServers).mockResolvedValue([
      mcpServer(),
      mcpServer({ id: 'account-mira', name: 'Notes', scope: { type: 'agents', agents: ['a'] } }),
    ]);
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Installed' });
    await expect(within(group).getByText('GitHub')).toBeVisible();
    const docs = within(group).getByRole('button', { name: /^Docs/ });
    await expect(within(docs).getByText('MCP server')).toBeVisible();
    await expect(docs.querySelector('svg.lucide-server')).not.toBeNull();
    // An agent's own server is in that agent's settings.
    await expect(screen.queryByText('Notes')).toBeNull();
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
