import type { ChannelAccountView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as gateway from '../../platform/gatewayApi';
import { mockThreads } from '../../storybook/threads';
import { ChannelsGroup } from './ChannelsGroup';

const channel = (provider: string, status: string): ChannelAccountView => ({
  id: `channel-${provider}`,
  agentId: 'agent-synthetic-1',
  provider,
  status,
  providerAddress: null,
  ownerAddress: null,
});

let gateways = 0;

const meta = {
  title: 'Components/Settings/Channels Group',
  component: ChannelsGroup,
  args: { gatewayUrl: '', agentId: 'agent-synthetic-1' },
  decorators: [
    (Story) => (
      <div className="w-[44rem] max-w-full p-6">
        <Story />
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://channels-${gateways}.test`;
    mockThreads();
  },
} satisfies Meta<typeof ChannelsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const None: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a channel' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Channels' })).toBeVisible());
  },
};

export const EachState: Story = {
  beforeEach: () => {
    mocked(gateway.listChannelAccounts).mockResolvedValue([
      channel('whatsapp', 'connected'),
      channel('telegram', 'pairing'),
      channel('discord', 'needs_pairing'),
      channel('slack', 'disconnected'),
      channel('teams', 'logged_out'),
    ]);
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'Channels' });
    for (const state of ['Connected', 'Waiting to be paired', 'Not paired', 'Off', 'Signed out'])
      await expect(within(group).getByText(state)).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: 'Manage WhatsApp' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Channels' })).toBeVisible());
  },
};

/** One this panel has no name for is shown as the gateway has it. */
export const NotKnownHere: Story = {
  beforeEach: () => {
    mocked(gateway.listChannelAccounts).mockResolvedValue([channel('carrier_pigeon', 'in_flight')]);
  },
  play: async () => {
    await expect(
      await screen.findByRole('button', { name: 'Manage carrier_pigeon' }),
    ).toBeInTheDocument();
    await expect(screen.getByText('in flight')).toBeInTheDocument();
  },
};

/** A gateway built without channels has no route for them, and so no place for them here. */
export const NoChannels: Story = {
  beforeEach: () => {
    mocked(gateway.listChannelAccounts).mockRejectedValue(new Error('not found'));
  },
  play: async ({ args }) => {
    await waitFor(() =>
      expect(gateway.listChannelAccounts).toHaveBeenCalledWith(
        args.gatewayUrl,
        args.agentId,
        expect.anything(),
      ),
    );
    await expect(screen.queryByRole('region', { name: 'Channels' })).toBeNull();
  },
};
