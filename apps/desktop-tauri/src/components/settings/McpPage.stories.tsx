import type { ConnectorAccountView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/mcpApi';
import { server, workspaceServers } from '../../storybook/mcp';
import { choose, closed, mira, PageRoom, refusal } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { McpPage } from './McpPage';

let gateways = 0;
let held: ConnectorAccountView[] = [];

const meta = {
  title: 'Components/Settings/Mcp Page',
  component: McpPage,
  args: { gatewayUrl: '', mode: 'local' },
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
    args.gatewayUrl = `http://mcp-${gateways}.test`;
    mockThreads();
    // Mira's own is listed by the gateway too, and is not for this page.
    held = [
      ...workspaceServers(),
      server({
        id: 'account-wiki-mira',
        name: 'Wiki',
        scope: { type: 'agents', agents: [mira.id] },
      }),
    ];
    mocked(api.listMcpServers).mockImplementation(async () => held);
    mocked(api.createMcpServer).mockReset();
    mocked(api.createMcpServer).mockImplementation(async (_url, made) => {
      const added = server({ id: 'account-new', name: made.name, scope: made.scope ?? undefined });
      held = [...held, added];
      return added;
    });
    mocked(api.updateMcpServer).mockReset();
    mocked(api.updateMcpServer).mockImplementation(async () => server());
    mocked(api.deleteMcpServer).mockReset();
    mocked(api.deleteMcpServer).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
  },
} satisfies Meta<typeof McpPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Only the workspace's: what an agent has of its own is on the page of that agent. */
export const OfTheWorkspace: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Servers' });
    await expect(within(group).getByText('Docs')).toBeVisible();
    await expect(within(group).getByText('Tracker')).toBeVisible();
    await expect(within(group).queryByText('Wiki')).toBeNull();
  },
};

export const Empty: Story = {
  beforeEach: () => {
    held = [];
  },
  play: async () => {
    await expect(await screen.findByText(/^No server yet/)).toBeVisible();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(api.listMcpServers).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    await expect(await screen.findByText('the gateway is away')).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  },
};

/** What somebody else made is listed, and has no menu. */
export const NotManaged: Story = {
  beforeEach: () => {
    held = [server({ canManage: false })];
  },
  play: async () => {
    await expect(await screen.findByText('Docs')).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'More about Docs' })).toBeNull();
  },
};

export const Adds: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: /Add a server/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent('Give it a name.');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Wiki');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Address' }),
      'https://mcp.example.com/mcp',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(api.createMcpServer).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ name: 'Wiki', transport: 'http', scope: { type: 'shared' } }),
      ),
    );
    await closed();
    await expect(await screen.findByText('Wiki')).toBeVisible();
  },
};

/** The gateway tries a server before it keeps it, and says why it will not. */
export const Refused: Story = {
  beforeEach: () => {
    mocked(api.createMcpServer).mockRejectedValue(refusal(422, 'The server did not answer.'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Add a server/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Wiki');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Address' }),
      'https://mcp.example.com/mcp',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await expect(await screen.findByText('The server did not answer.')).toBeVisible();
    await expect(screen.getByRole('dialog')).toBeVisible();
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

export const Renames: Story = {
  play: async ({ args }) => {
    await choose('Tracker', 'Edit');
    const field = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Issues{Enter}');
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith(args.gatewayUrl, 'account-tracker', {
        name: 'Issues',
        scope: null,
      }),
    );
  },
};

/** Who gets it is not asked: each agent switches it on or off for itself. */
export const NoSayOnWho: Story = {
  play: async () => {
    await choose('Tracker', 'Edit');
    await expect(await screen.findByRole('textbox', { name: 'Name' })).toBeVisible();
    await expect(screen.queryByText('Who gets it')).toBeNull();
    await expect(screen.queryByRole('button', { name: 'Only some' })).toBeNull();
  },
};

/** Only the app's own gateway runs programs: a server's has no command to give. */
export const NoCommandOnAServer: Story = {
  args: { mode: 'server' },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Add a server/ }));
    const dialog = await screen.findByRole('dialog');
    await expect(within(dialog).queryByRole('button', { name: 'Command' })).toBeNull();
  },
};

export const WithACommand: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Add a server/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Command' }));
    await expect(within(dialog).getByRole('textbox', { name: 'Command' })).toBeVisible();
  },
};
