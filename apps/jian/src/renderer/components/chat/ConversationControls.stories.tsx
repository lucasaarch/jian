import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor, within } from 'storybook/test';
import { ConversationControls } from './ConversationControls';

const idle = {
  objective: null,
  runId: null,
  protection: 'full' as const,
  workers: [],
  requests: [],
  steering: [],
};

const meta = {
  title: 'Components/Conversation Controls',
  component: ConversationControls,
  args: {
    control: idle,
    pending: false,
    onUpdate: fn(async () => true),
  },
} satisfies Meta<typeof ConversationControls>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  args: {
    control: {
      ...idle,
      workers: [{ id: 'old', brief: 'Check the reference list', status: 'completed' }],
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button')).not.toBeInTheDocument();
  },
};

export const Objective: Story = {
  args: {
    control: {
      ...idle,
      runId: 'run-1',
      objective: { status: 'active', text: 'Review the draft', continuations: 0 },
    },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Objective/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Objective' });
    const details = within(dialog);
    await waitFor(() => expect(details.getByText('Review the draft')).toBeVisible());
    await expect(details.queryByRole('textbox')).not.toBeInTheDocument();
    await expect(details.queryByRole('button')).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const Completed: Story = {
  args: {
    control: {
      ...idle,
      objective: {
        status: 'completed',
        text: 'Review the draft',
        note: 'All references verified.',
        continuations: 1,
      },
    },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Objective/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Objective' });
    await waitFor(() => expect(within(dialog).getByText('All references verified.')).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const Workers: Story = {
  args: {
    control: {
      ...idle,
      runId: 'run-1',
      workers: [
        { id: 'worker-1', brief: 'Check the reference list', status: 'running' },
        { id: 'worker-2', brief: 'Review the draft', status: 'completed' },
      ],
    },
  },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /worker/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Workers' });
    const controls = within(dialog);
    await userEvent.click(
      controls.getByRole('button', { name: 'Cancel worker: Check the reference list' }),
    );
    await expect(args.onUpdate).toHaveBeenCalledWith({ action: 'cancel-worker', id: 'worker-1' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};
