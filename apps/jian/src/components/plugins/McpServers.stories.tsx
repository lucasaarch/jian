import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import type { McpServerView } from '../../lib/mcpServer';
import * as api from '../../platform/mcpApi';
import { openLink } from '../../platform/openExternalUrl';
import * as plugins from '../../platform/pluginsApi';
import { mcpServer, workspaceServers } from '../../storybook/mcp';
import { closed, mira, PageRoom, refusal, withoutAnimations } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { PluginsPage } from './PluginsPage';

let gateways = 0;
let held: McpServerView[] = [];

/** Opens a server from the Installed list and does one of the things its dialog offers. */
async function choose(name: string, action: string) {
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
  const dialog = await screen.findByRole('dialog', { name });
  await userEvent.click(within(dialog).getByRole('button', { name: action }));
}

/** The + menu's Add MCP server. */
async function addServer() {
  await userEvent.click(await screen.findByRole('button', { name: 'New Plugin' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Add MCP server' }));
}

const meta = {
  title: 'Components/Plugins/MCP Servers',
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
    args.gatewayUrl = `http://mcp-servers-${gateways}.test`;
    mockThreads();
    mocked(plugins.listPlugins).mockResolvedValue({ items: [] });
    mocked(plugins.listPluginAccounts).mockResolvedValue([]);
    // Mira's own is listed by the gateway too, and is not for this page.
    held = [
      ...workspaceServers(),
      mcpServer({
        id: 'account-wiki-mira',
        name: 'Wiki',
        scope: { type: 'agents', agents: [mira.id] },
      }),
    ];
    mocked(api.listMcpServers).mockImplementation(async () => held);
    mocked(api.createMcpServer).mockReset();
    mocked(api.createMcpServer).mockImplementation(async (_url, made) => {
      const added = mcpServer({
        id: 'account-new',
        name: made.name,
        scope: made.scope ?? undefined,
      });
      held = [...held, added];
      return added;
    });
    mocked(api.updateMcpServer).mockReset();
    mocked(api.updateMcpServer).mockImplementation(async () => mcpServer());
    mocked(api.startMcpLogin).mockReset();
    mocked(api.startMcpLogin).mockResolvedValue({
      openUrl: 'https://auth.example.com/authorize',
      accountRef: 'ref-wiki',
    });
    mocked(openLink).mockReset();
    mocked(openLink).mockResolvedValue();
    // The sign-in is finished in the browser; until a story says otherwise it is still there.
    mocked(plugins.connectStatus).mockReset();
    mocked(plugins.connectStatus).mockResolvedValue({ state: 'pending' });
    mocked(api.deleteMcpServer).mockReset();
    mocked(api.deleteMcpServer).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
    // The list fades in once it is read; what is checked is what it says, so it is there at once.
    return withoutAnimations();
  },
} satisfies Meta<typeof PluginsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Only the workspace's: what an agent has of its own is on the page of that agent. */
export const OfTheWorkspace: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Installed' });
    await expect(within(group).getByText('Docs')).toBeVisible();
    await expect(within(group).getByText('Tracker')).toBeVisible();
    await expect(within(group).queryByText('Wiki')).toBeNull();
  },
};

export const Empty: Story = {
  beforeEach: () => {
    held = [];
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(api.listMcpServers).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    // A list that does not come is asked for once more, a second later, before it says why.
    const said = await screen.findByText('the gateway is away', undefined, { timeout: 4000 });
    await expect(said).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  },
};

const typeIn = async (dialog: HTMLElement, name: string, text: string) =>
  userEvent.type(within(dialog).getByRole('textbox', { name }), text);

/** Each server says whether it works in its row, and what it offers and why it fails in its dialog. */
export const ShowsStatus: Story = {
  beforeEach: () => {
    held = [
      mcpServer(),
      mcpServer({ id: 'wait', name: 'Wait', status: 'checking', toolCount: null }),
      mcpServer({
        id: 'sign',
        name: 'Sign',
        status: 'needsSignIn',
        toolCount: null,
        auth: 'oauth',
      }),
      mcpServer({
        id: 'down',
        name: 'Down',
        status: 'failed',
        toolCount: null,
        problem: 'could not reach the MCP server',
      }),
    ];
  },
  play: async () => {
    const row = async (name: string) =>
      within(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
    await expect((await row('Docs')).getByText('Connected')).toBeVisible();
    await expect((await row('Wait')).getByText('Checking…')).toBeVisible();
    await expect((await row('Sign')).getByText('Needs sign-in')).toBeVisible();
    await expect((await row('Down')).getByText('Not connected')).toBeVisible();
    await userEvent.click(await screen.findByRole('button', { name: /^Docs/ }));
    await expect(
      within(await screen.findByRole('dialog', { name: 'Docs' })).getByText('3 tools'),
    ).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await closed();
    await userEvent.click(await screen.findByRole('button', { name: /^Down/ }));
    await expect(
      within(await screen.findByRole('dialog', { name: 'Down' })).getByText(
        'could not reach the MCP server',
      ),
    ).toBeVisible();
  },
};

/** The Add button waits until the form is valid; a problem is told once the field was visited. */
export const Adds: Story = {
  play: async ({ args }) => {
    await addServer();
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveFocus(),
    );
    const add = within(dialog).getByRole('button', { name: 'Add' });
    await expect(add).toBeDisabled();
    await userEvent.tab();
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent('Give it a name.');
    await typeIn(dialog, 'Name', 'Wiki');
    await typeIn(dialog, 'Address', 'https://mcp.example.com/mcp');
    await expect(add).toBeEnabled();
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Address' }), '{Enter}');
    await waitFor(() =>
      expect(api.createMcpServer).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({
          name: 'Wiki',
          transport: 'http',
          headers: {},
          scope: { type: 'shared' },
        }),
      ),
    );
    await closed();
    await expect(await screen.findByText('Wiki')).toBeVisible();
  },
};

/** The gateway tries a server before it keeps it, and says why it will not, in the dialog. */
export const Refused: Story = {
  beforeEach: () => {
    mocked(api.createMcpServer).mockRejectedValue(refusal(422, 'The server did not answer.'));
  },
  play: async () => {
    await addServer();
    const dialog = await screen.findByRole('dialog');
    await typeIn(dialog, 'Name', 'Wiki');
    await typeIn(dialog, 'Address', 'https://mcp.example.com/mcp');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await expect(await within(dialog).findByText('The server did not answer.')).toBeVisible();
    await expect(dialog).toBeVisible();
    // Typing on is a new try: what was said of the last one goes.
    await typeIn(dialog, 'Name', '2');
    await waitFor(() =>
      expect(within(dialog).queryByText('The server did not answer.')).toBeNull(),
    );
  },
};

/** Escape leaves without adding anything. */
export const Cancels: Story = {
  play: async () => {
    await addServer();
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await closed();
    await expect(api.createMcpServer).not.toHaveBeenCalled();
  },
};

/** Headers are rows of a name and a masked value, which can be shown, and added and removed. */
export const AddsWithHeaders: Story = {
  play: async ({ args }) => {
    await addServer();
    const dialog = await screen.findByRole('dialog');
    await typeIn(dialog, 'Name', 'Wiki');
    await typeIn(dialog, 'Address', 'https://mcp.example.com/mcp');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Headers' }));
    const add = within(dialog).getByRole('button', { name: 'Add' });
    await expect(add).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add header' }));
    const name = within(dialog).getByRole('textbox', { name: 'Name of header new' });
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.type(name, 'Authorization');
    const value = within(dialog).getByLabelText('Value of header Authorization');
    await expect(value).toHaveAttribute('type', 'password');
    await userEvent.type(value, 'Bearer sk-synthetic');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Show the value of header Authorization' }),
    );
    await expect(value).toHaveAttribute('type', 'text');
    // A second one, left half done, stops it; removing it lets it go on.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add header' }));
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name of header new' }),
      'X-Team',
    );
    await expect(add).toBeDisabled();
    await expect(await within(dialog).findByText('Give X-Team a value.')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove header X-Team' }));
    await userEvent.click(add);
    await waitFor(() =>
      expect(api.createMcpServer).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({
          headers: { Authorization: 'Bearer sk-synthetic' },
        }),
      ),
    );
  },
};

/** OAuth is a choice of its own: no headers, and the sign-in follows. */
export const AddsWithOauth: Story = {
  play: async ({ args }) => {
    await addServer();
    const dialog = await screen.findByRole('dialog');
    await typeIn(dialog, 'Name', 'Wiki');
    await typeIn(dialog, 'Address', 'https://mcp.example.com/mcp');
    await userEvent.click(within(dialog).getByRole('button', { name: 'OAuth' }));
    await expect(within(dialog).queryByRole('group', { name: 'Headers' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    // Nothing is made until the person signed in: the sign-in starts, in the browser.
    await waitFor(() =>
      expect(api.startMcpLogin).toHaveBeenCalledWith(args.gatewayUrl, {
        name: 'Wiki',
        settings: { url: 'https://mcp.example.com/mcp', transport: 'http' },
        scope: { type: 'shared' },
      }),
    );
    await expect(openLink).toHaveBeenCalledWith('https://auth.example.com/authorize');
    const login = await screen.findByRole('dialog', { name: 'Sign in to Wiki' });
    await waitFor(() => expect(login).toBeVisible());
    await expect(within(login).getByRole('status')).toHaveTextContent(
      'Waiting for you to finish in the browser…',
    );
    await waitFor(() =>
      expect(plugins.connectStatus).toHaveBeenCalledWith(args.gatewayUrl, 'mcp', 'ref-wiki'),
    );
    await expect(api.createMcpServer).not.toHaveBeenCalled();
  },
};

/** The authorization server sent the person back to the gateway, which made the server. */
export const OauthSignInEndsInTheBrowser: Story = {
  beforeEach: () => {
    mocked(plugins.connectStatus).mockImplementation(async () => {
      const made = mcpServer({ id: 'account-wiki', name: 'Wiki', auth: 'oauth' });
      held = [...held, made];
      return { state: 'connected', account: made };
    });
  },
  play: async () => {
    await addServer();
    const dialog = await screen.findByRole('dialog');
    await typeIn(dialog, 'Name', 'Wiki');
    await typeIn(dialog, 'Address', 'https://mcp.example.com/mcp');
    await userEvent.click(within(dialog).getByRole('button', { name: 'OAuth' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    // The toast slides in; that it says so is what counts.
    await expect(await screen.findByText('Signed in to Wiki.')).toBeInTheDocument();
    await closed();
    const group = await screen.findByRole('region', { name: 'Installed' });
    await expect(await within(group).findByText('Wiki')).toBeVisible();
  },
};

export const Deletes: Story = {
  play: async ({ args }) => {
    await choose('Tracker', 'Delete');
    const ask = await screen.findByRole('dialog');
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await expect(api.deleteMcpServer).not.toHaveBeenCalled();
    await closed();
    await choose('Tracker', 'Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() =>
      expect(api.deleteMcpServer).toHaveBeenCalledWith(args.gatewayUrl, 'account-tracker'),
    );
    await waitFor(() => expect(screen.queryByText('Tracker')).toBeNull());
  },
};

/** What is changed starts from the server: a saved value is said to be set and is never shown. */
export const Edits: Story = {
  play: async ({ args }) => {
    await choose('Docs', 'Edit');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByRole('textbox', { name: 'Name' })).toHaveValue('Docs');
    await expect(within(dialog).getByRole('textbox', { name: 'Address' })).toHaveValue(
      'https://mcp.example.com/mcp',
    );
    // Nothing changed yet, so nothing to save; the transport is not asked again.
    const save = within(dialog).getByRole('button', { name: 'Save' });
    await expect(save).toBeDisabled();
    await expect(within(dialog).queryByRole('button', { name: 'Command' })).toBeNull();
    const value = within(dialog).getByLabelText('Value of header Authorization');
    await expect(value).toHaveValue('');
    await expect(value).toHaveAttribute('placeholder', 'Saved. Type to replace it.');
    await expect(
      within(dialog).getByRole('button', { name: 'Show the value of header Authorization' }),
    ).toBeDisabled();
    // Renamed with the saved value left alone: it is kept, not sent.
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Wiki{Enter}');
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith(
        args.gatewayUrl,
        'account-docs',
        expect.objectContaining({ name: 'Wiki', headers: { Authorization: null }, oauth: false }),
      ),
    );
    await closed();
  },
};

/** A saved value is replaced by typing, and taken away with its row. */
export const EditsSecrets: Story = {
  play: async ({ args }) => {
    await choose('Docs', 'Edit');
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      await within(dialog).findByLabelText('Value of header Authorization'),
      'Bearer sk-synthetic-2',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenLastCalledWith(
        args.gatewayUrl,
        'account-docs',
        expect.objectContaining({ headers: { Authorization: 'Bearer sk-synthetic-2' } }),
      ),
    );
    await closed();
    await choose('Docs', 'Edit');
    const again = await screen.findByRole('dialog');
    await userEvent.click(
      await within(again).findByRole('button', { name: 'Remove header Authorization' }),
    );
    // Headers with none is nothing to save: no authentication is the way to have none.
    await expect(await within(again).findByText('Add at least one header.')).toBeVisible();
    await expect(within(again).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(within(again).getByRole('button', { name: 'None' }));
    await userEvent.click(within(again).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenLastCalledWith(
        args.gatewayUrl,
        'account-docs',
        expect.objectContaining({ headers: {}, oauth: false }),
      ),
    );
  },
};

/** A change the server does not answer to is refused, and said where the person is. */
export const EditRefused: Story = {
  beforeEach: () => {
    mocked(api.updateMcpServer).mockRejectedValue(refusal(400, 'The server refused the key.'));
  },
  play: async () => {
    await choose('Docs', 'Edit');
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      await within(dialog).findByLabelText('Value of header Authorization'),
      'wrong',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await expect(await within(dialog).findByText('The server refused the key.')).toBeVisible();
    await expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
  },
};

/** Who gets it is not asked: each agent switches it on or off for itself. */
export const NoSayOnWho: Story = {
  play: async () => {
    await choose('Tracker', 'Edit');
    const name = await screen.findByRole('textbox', { name: 'Name' });
    // The edit dialog comes in as the server's leaves.
    await waitFor(() => expect(name).toBeVisible());
    await expect(screen.queryByText('Who gets it')).toBeNull();
    await expect(screen.queryByRole('button', { name: 'Only some' })).toBeNull();
  },
};

/** A command would run on the gateway's server, not the person's computer: none is offered. */
export const NoCommand: Story = {
  play: async () => {
    await addServer();
    const dialog = await screen.findByRole('dialog');
    await expect(within(dialog).queryByRole('button', { name: 'Command' })).toBeNull();
  },
};
