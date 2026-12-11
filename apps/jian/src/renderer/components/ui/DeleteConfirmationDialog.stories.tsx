import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen } from 'storybook/test';
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog';

const copy = fn(async (_text: string) => {});

const meta = {
  title: 'Components/Delete Confirmation Dialog',
  component: DeleteConfirmationDialog,
  args: {
    open: true,
    name: 'Demo Agent',
    title: 'Delete agent?',
    action: 'Delete agent',
    children: 'This permanently deletes the agent and its conversations.',
    onConfirm: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof DeleteConfirmationDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ExactName: Story = {
  beforeEach: () => {
    const writeText = navigator.clipboard.writeText;
    navigator.clipboard.writeText = copy;
    return () => {
      navigator.clipboard.writeText = writeText;
    };
  },
  play: async ({ args, userEvent }) => {
    const name = await screen.findByRole('textbox', { name: 'Type the name to confirm' });
    const confirm = screen.getByRole('button', { name: /^Delete agent$/ });
    const copyField = screen.getByText('Demo Agent', { exact: true }).parentElement;
    await expect(copyField?.getBoundingClientRect().height).toBeCloseTo(
      name.getBoundingClientRect().height,
    );
    await expect(confirm).toBeDisabled();

    await userEvent.type(name, 'demo agent{Enter}');
    await expect(confirm).toBeDisabled();
    await expect(args.onConfirm).not.toHaveBeenCalled();
    await userEvent.clear(name);
    await userEvent.type(name, 'Demo Agent ');
    await expect(confirm).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Copy name' }));
    await expect(copy).toHaveBeenCalledWith('Demo Agent');
    await expect(await screen.findByText('Name copied.')).toHaveClass('sr-only');

    await userEvent.clear(name);
    await userEvent.type(name, 'Demo Agent');
    await expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await expect(args.onConfirm).toHaveBeenCalledTimes(1);
  },
};
