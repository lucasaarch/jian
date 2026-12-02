import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as gateway from '../../platform/gatewayApi';
import { mockThreads } from '../../storybook/threads';
import { AgentPage } from './AgentPage';

const mira: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: 'Answer in one line.',
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const theo: AgentSummary = { ...mira, id: 'agent-synthetic-2', name: 'Theo', canManage: false };

// Each story its own gateway: what one left in the cache is not the next one's.
let gateways = 0;

const meta = {
  title: 'Components/Settings/Agent Page',
  component: AgentPage,
  parameters: { layout: 'fullscreen' },
  args: {
    gatewayUrl: '',
    mode: 'local',
    agent: mira,
    agents: [mira, theo],
    onGo: fn(),
    onArchived: fn(),
  },
  render: (args) => (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <AgentPage {...args} />
    </div>
  ),
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://agent-${gateways}.test`;
    mockThreads();
    mocked(gateway.loadGatewaySetup).mockResolvedValue({ agents: [mira, theo], providers: [] });
    mocked(gateway.updateAgent).mockResolvedValue(mira);
    mocked(gateway.archiveAgent).mockResolvedValue(mira);
  },
} satisfies Meta<typeof AgentPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Only what was changed is sent: the rest may have changed elsewhere meanwhile. */
export const Edits: Story = {
  play: async ({ args }) => {
    const instructions = await screen.findByRole('textbox', { name: 'Instructions' });
    await expect(instructions).toHaveValue('Answer in one line.');
    await expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await userEvent.type(instructions, ' In Portuguese.');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await expect(instructions).toHaveValue('Answer in one line.');

    await userEvent.clear(instructions);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(gateway.updateAgent).toHaveBeenCalledWith(args.gatewayUrl, mira.id, {
      instructions: '',
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());

    const name = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  },
};

/** What was written stays, with the reason it was not kept. */
export const NotSaved: Story = {
  beforeEach: () => {
    mocked(gateway.updateAgent).mockRejectedValue(new Error('too long'));
  },
  play: async () => {
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.type(name, ' II');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(gateway.updateAgent).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    await expect(name).toHaveValue('Mira II');
  },
};

/** Two questions, and the second is there only where the first was said yes to. */
export const OnItsOwn: Story = {
  play: async ({ args }) => {
    const group = await screen.findByRole('region', { name: 'On its own' });
    const proactive = within(group).getByRole('switch', { name: 'Proactive' });
    const acts = () => within(group).queryByRole('switch', { name: 'Can act on its own' });
    const saved = (mode: string) =>
      waitFor(() =>
        expect(gateway.saveProactivity).toHaveBeenLastCalledWith(args.gatewayUrl, mira.id, {
          mode,
        }),
      );
    await expect(proactive).toBeChecked();
    await expect(acts()).not.toBeChecked();

    await userEvent.click(acts() as HTMLElement);
    await saved('act');
    await expect(acts()).toBeChecked();
    await userEvent.click(proactive);
    await saved('off');
    await waitFor(() => expect(acts()).toBeNull());
    // On again it suggests: that it may act is not remembered from before, it is said.
    await userEvent.click(proactive);
    await saved('suggest');
    await waitFor(() => expect(acts()).not.toBeChecked());
  },
};

/** What could not be kept goes back to what it is. */
export const NotKept: Story = {
  beforeEach: () => {
    mocked(gateway.saveProactivity).mockRejectedValue(new Error('the gateway is away'));
  },
  play: async () => {
    const acts = await screen.findByRole('switch', { name: 'Can act on its own' });
    await userEvent.click(acts);
    await expect(await screen.findByText('the gateway is away')).toBeInTheDocument();
    await waitFor(() => expect(acts).not.toBeChecked());
  },
};

export const Archives: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    await expect(gateway.archiveAgent).not.toHaveBeenCalled();
    const ask = await screen.findByRole('dialog');
    await userEvent.click(within(ask).getByRole('button', { name: 'Archive' }));
    await expect(gateway.archiveAgent).toHaveBeenCalledWith(args.gatewayUrl, mira.id);
    await waitFor(() => expect(args.onArchived).toHaveBeenCalledOnce());
  },
};

/** A build with no channels has no place for them here. */
export const NoChannels: Story = {
  beforeEach: () => {
    mocked(gateway.listChannelAccounts).mockRejectedValue(new Error('not found'));
  },
  play: async () => {
    await screen.findByRole('textbox', { name: 'Name' });
    await expect(screen.queryByRole('region', { name: 'Channels' })).toBeNull();
  },
};

/** Somebody else's agent is shown, and not changed. */
export const NotYours: Story = {
  args: { agent: theo },
  play: async () => {
    await expect(await screen.findByText(/Only who made it/)).toBeVisible();
    await expect(screen.queryByRole('textbox')).toBeNull();
    await expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  },
};

/** What is a page of its own is one step further. */
export const LeadsOn: Story = {
  play: async ({ args }) => {
    for (const [name, part] of [
      [/^Memories/, 'memories'],
      [/^Skills/, 'skills'],
      [/^Schedules/, 'schedules'],
    ] as const) {
      await userEvent.click(await screen.findByRole('button', { name }));
      await expect(args.onGo).toHaveBeenLastCalledWith(part);
    }
  },
};
