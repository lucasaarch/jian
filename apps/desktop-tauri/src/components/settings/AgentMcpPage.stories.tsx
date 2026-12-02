import type { AgentMcpServerView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/mcpApi';
import { agentServer, miraServers, offeredTools, server } from '../../storybook/mcp';
import { choose, closed, mira, PageRoom } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { AgentMcpPage } from './AgentMcpPage';

let gateways = 0;
let held: AgentMcpServerView[] = [];

const meta = {
  title: 'Components/Settings/Agent Mcp Page',
  component: AgentMcpPage,
  args: { gatewayUrl: '', mode: 'local', agent: mira, onBack: fn() },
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
    args.gatewayUrl = `http://agent-mcp-${gateways}.test`;
    mockThreads();
    held = miraServers();
    mocked(api.listAgentMcp).mockImplementation(async () => ({ items: held }));
    mocked(api.setAgentMcp).mockReset();
    mocked(api.setAgentMcp).mockImplementation(async (_url, _agent, id, enabled) => {
      held = held.map((one) => (one.id === id ? { ...one, enabled } : one));
      return agentServer({ enabled });
    });
    mocked(api.listMcpTools).mockResolvedValue({ items: offeredTools });
    mocked(api.setMcpTools).mockReset();
    mocked(api.setMcpTools).mockImplementation(async (_url, _agent, id, tools) => {
      held = held.map((one) => (one.id === id ? { ...one, tools } : one));
      return agentServer({ tools });
    });
    mocked(api.createMcpServer).mockReset();
    mocked(api.createMcpServer).mockResolvedValue(server());
    mocked(api.deleteMcpServer).mockReset();
    mocked(api.deleteMcpServer).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
  },
} satisfies Meta<typeof AgentMcpPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The workspace's and the agent's own, apart; a tool choice and a replacement are said. */
export const Lists: Story = {
  play: async ({ args }) => {
    const workspace = await screen.findByRole('region', { name: 'Workspace' });
    await expect(within(workspace).getByText('Docs')).toBeVisible();
    await expect(within(workspace).getByText('Only lookup, summarize')).toBeVisible();
    await expect(within(workspace).getByText(/its own Wiki is used instead/)).toBeVisible();
    const own = screen.getByRole('region', { name: 'Mira' });
    await expect(within(own).getByText('Notes')).toBeVisible();
    await expect(within(own).getByRole('button', { name: 'Add one for Mira' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Mira' }));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

/** The switch is the agent's own: it says nothing of anyone else's. */
export const SwitchesOnAndOff: Story = {
  play: async ({ args }) => {
    const sign = (name: string) => screen.getByRole('switch', { name });
    await waitFor(() => expect(sign('Docs')).toBeChecked());
    await expect(sign('Tracker')).not.toBeChecked();
    await userEvent.click(sign('Tracker'));
    await expect(api.setAgentMcp).toHaveBeenLastCalledWith(
      args.gatewayUrl,
      mira.id,
      'account-tracker',
      true,
    );
    await waitFor(() => expect(sign('Tracker')).toBeChecked());
    await userEvent.click(sign('Docs'));
    await waitFor(() => expect(sign('Docs')).not.toBeChecked());
    await userEvent.click(sign('Notes'));
    await waitFor(() => expect(sign('Notes')).not.toBeChecked());
  },
};

export const StaysOffWhenNotKept: Story = {
  beforeEach: () => {
    mocked(api.setAgentMcp).mockRejectedValue(new Error('It could not be kept.'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('switch', { name: 'Tracker' }));
    await expect(await screen.findByText('It could not be kept.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Tracker' })).not.toBeChecked());
  },
};

/** What is the workspace's is not changed here: the only thing to do to it is choose its tools. */
export const WorkspaceMenuHasOneThing: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'More about Docs' }));
    const items = await screen.findAllByRole('menuitem');
    await expect(items.map((item) => item.textContent)).toEqual(['Choose tools']);
  },
};

export const OwnMenu: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'More about Notes' }));
    const items = await screen.findAllByRole('menuitem');
    await expect(items.map((item) => item.textContent)).toEqual([
      'Edit',
      'Choose tools',
      'Sign in',
      'Delete',
    ]);
  },
};

/** With no choice every tool is on; leaving one out keeps the others, and the rest are listed. */
export const ChoosesTools: Story = {
  play: async ({ args }) => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByText('lookup')).toBeVisible();
    await expect(within(dialog).getByText(/Finds pages that match/)).toBeVisible();
    await expect(within(dialog).getByRole('switch', { name: 'All tools' })).toBeChecked();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'write' }));
    await expect(within(dialog).getByRole('switch', { name: 'All tools' })).not.toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.setMcpTools).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'account-docs', [
        'lookup',
        'summarize',
      ]),
    );
    await closed();
    await expect(await screen.findByText('Only lookup, summarize')).toBeVisible();
  },
};

/** Where tools were chosen the dialog starts from them, and All tools lifts the limit. */
export const BackToAllTools: Story = {
  play: async ({ args }) => {
    await choose('Search', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('switch', { name: 'lookup' })).toBeChecked(),
    );
    await expect(within(dialog).getByRole('switch', { name: 'write' })).not.toBeChecked();
    await expect(within(dialog).getByRole('switch', { name: 'All tools' })).not.toBeChecked();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'All tools' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.setMcpTools).toHaveBeenCalledWith(
        args.gatewayUrl,
        mira.id,
        'account-search',
        null,
      ),
    );
  },
};

/** The dialog as it opens on a server with tools chosen. */
export const ToolsDialog: Story = {
  play: async () => {
    await choose('Search', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByText('summarize')).toBeVisible();
    await expect(within(dialog).getByText('Search', { exact: false })).toBeVisible();
  },
};

/** None at all is the switch's to say. */
export const NoToolsNeedsTheSwitch: Story = {
  play: async () => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(await within(dialog).findByRole('switch', { name: 'All tools' }));
    await expect(within(dialog).getByText(/switch the server off/)).toBeVisible();
    await expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  },
};

/** A server that does not answer cannot be asked what it offers. */
export const ToolsNotRead: Story = {
  beforeEach: () => {
    mocked(api.listMcpTools).mockRejectedValue(new Error('The server did not answer.'));
  },
  play: async () => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The server did not answer.',
    );
    await expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
  },
};

export const RemovesOwn: Story = {
  play: async ({ args }) => {
    await choose('Notes', 'Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() =>
      expect(api.deleteMcpServer).toHaveBeenCalledWith(args.gatewayUrl, 'account-notes-mira'),
    );
    await waitFor(() => expect(screen.queryByText('Notes')).toBeNull());
  },
};

export const Empty: Story = {
  beforeEach: () => {
    held = [];
  },
  play: async () => {
    await expect(await screen.findByText('The workspace has no server yet.')).toBeVisible();
    await expect(screen.getByText('Mira has none of its own.')).toBeVisible();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(api.listAgentMcp).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    await expect(await screen.findByText('the gateway is away')).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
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
