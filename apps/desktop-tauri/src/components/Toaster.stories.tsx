import type { Meta, StoryObj } from '@storybook/react-vite';
import { toast } from 'sonner';
import { expect, screen, userEvent, waitFor } from 'storybook/test';
import { Button } from './Button';
import { Toaster } from './Toaster';

// The Toaster itself is mounted once for every story by the preview decorator.
const meta = {
  title: 'Components/Toaster',
  component: Toaster,
  beforeEach: () => {
    toast.dismiss();
  },
} satisfies Meta<typeof Toaster>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ErrorToast: Story = {
  render: () => (
    <Button onClick={() => toast.error('The gateway could not save this agent.')}>
      Show error
    </Button>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Show error' }));
    const message = await screen.findByText('The gateway could not save this agent.');
    await waitFor(() => expect(message).toBeVisible());
  },
};

export const Dismissed: Story = {
  render: () => <Button onClick={() => toast.success('Your agent is ready.')}>Show success</Button>,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Show success' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss notification' }));
    await waitFor(() => expect(screen.queryByText('Your agent is ready.')).toBeNull());
  },
};
