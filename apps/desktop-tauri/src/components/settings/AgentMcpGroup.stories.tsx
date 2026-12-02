import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/mcpApi';
import { server, theo, withReplacement } from '../../storybook/mcp';
import { mira, PageRoom } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { AgentMcpGroup } from './AgentMcpGroup';

let gateways = 0;

const meta = {
  title: 'Components/Settings/Agent Mcp Group',
  component: AgentMcpGroup,
  args: { gatewayUrl: '', mode: 'local', agent: mira, agents: [mira, theo] },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <PageRoom>
        <div className="mx-auto w-full max-w-2xl p-6">
          <Story />
        </div>
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://agent-mcp-${gateways}.test`;
    mockThreads();
    mocked(api.listMcpServers).mockResolvedValue(withReplacement());
    mocked(api.createMcpServer).mockReset();
    mocked(api.createMcpServer).mockResolvedValue(server());
  },
} satisfies Meta<typeof AgentMcpGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Mira's Docs is used, and the workspace's Docs is said not to be. */
export const WithReplacement: Story = {
  play: async () => {
    const group = await screen.findByRole('region', { name: 'MCP' });
    await expect(await within(group).findByText(/Used in the place of Docs/)).toBeVisible();
    await expect(within(group).getByText(/Not used by Mira/)).toBeVisible();
    await expect(within(group).getByText('Tracker')).toBeVisible();
  },
};

/** Another agent keeps the workspace's, and has nothing of Mira's. */
export const AnotherAgent: Story = {
  args: { agent: theo },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'MCP' });
    await expect(await within(group).findByText('Docs')).toBeVisible();
    await expect(within(group).queryByText(/Not used by/)).toBeNull();
    await expect(within(group).queryByText(/Used in the place of/)).toBeNull();
  },
};

export const None: Story = {
  beforeEach: () => {
    mocked(api.listMcpServers).mockResolvedValue([]);
  },
  play: async () => {
    await expect(await screen.findByText('None yet')).toBeVisible();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(api.listMcpServers).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    await expect(await screen.findByText('the gateway is away')).toBeVisible();
  },
};

/** Added here it is for this agent alone. */
export const AddsOneForTheAgent: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add one for Mira' }));
    const dialog = await screen.findByRole('dialog');
    await expect(within(dialog).getByText(/Only Mira gets it/)).toBeVisible();
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Docs');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Address' }),
      'https://mcp.example.com/mcp',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(api.createMcpServer).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ scope: { type: 'agents', agents: [mira.id] } }),
      ),
    );
  },
};
