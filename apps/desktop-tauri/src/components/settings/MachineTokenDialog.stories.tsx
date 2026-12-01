import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { unseen } from '../../storybook/machines';
import { MachineTokenDialog } from './MachineTokenDialog';

const meta = {
  title: 'Components/Settings/Machine Token Dialog',
  component: MachineTokenDialog,
  args: {
    open: true,
    gatewayUrl: 'https://jian.example.com/',
    made: { machine: unseen(), token: 'token-synthetic-value' },
    connected: false,
    onOpenChange: fn(),
  },
} satisfies Meta<typeof MachineTokenDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The token is not in the command: what is typed into a terminal stays in its history. */
export const Waits: Story = {
  play: async ({ args }) => {
    const command = 'jian-remote install --gateway https://jian.example.com --token-prompt';
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog).toBeVisible());
    await expect(dialog).toHaveTextContent(command);
    await expect(screen.getByText('token-synthetic-value')).toBeVisible();
    await expect(screen.getByRole('status')).toHaveTextContent('Waiting for it to connect.');
    await expect(screen.queryByText(/works only on the computer/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

export const Connected: Story = {
  args: { connected: true },
  play: async () => {
    await expect(await screen.findByRole('status')).toHaveTextContent('Connected.');
  },
};

/** Without https no other computer can connect, and it says so before it is tried. */
export const OnlyOnTheGatewaysOwn: Story = {
  args: { gatewayUrl: 'http://127.0.0.1:4410' },
  play: async () => {
    await waitFor(() => expect(screen.getByText(/works only on the computer/)).toBeVisible());
  },
};

export const LongName: Story = {
  args: { made: { machine: unseen({ name: 'w'.repeat(80) }), token: 'token-synthetic-value' } },
};
