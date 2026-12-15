import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor, within } from 'storybook/test';
import { ConversationControls } from './ConversationControls';

const meta = {
  title: 'Components/Conversation Controls',
  component: ConversationControls,
  args: {
    objective: null,
    workers: [{ id: 'worker-1', brief: 'Check the reference list', status: 'running' }],
    pending: false,
    error: null,
    unavailable: null,
    onUpdate: fn(async () => true),
  },
} satisfies Meta<typeof ConversationControls>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Objective: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Objective' }));
    const dialog = await screen.findByRole('dialog', { name: 'Objective' });
    const controls = within(dialog);
    const save = controls.getByRole('button', { name: 'Set objective' });
    await expect(save).toBeDisabled();
    await userEvent.type(controls.getByRole('textbox', { name: 'Objective' }), 'Review the draft');
    await userEvent.click(save);
    await expect(args.onUpdate).toHaveBeenCalledWith({
      action: 'objective',
      status: 'active',
      text: 'Review the draft',
    });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const Workers: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Workers: 1 running' }));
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
