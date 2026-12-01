import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { ConfirmDialog } from './ConfirmDialog';

const meta = {
  title: 'Components/Confirm Dialog',
  component: ConfirmDialog,
  args: {
    open: true,
    title: 'Delete Work?',
    text: 'What is in it is kept.',
    action: 'Delete',
    onConfirm: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof ConfirmDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Asks: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    await expect(args.onConfirm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};

/** While it is done it is not done again. */
export const Busy: Story = {
  args: { busy: true },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Delete' })).toBeDisabled();
  },
};

export const TakesNothingAway: Story = {
  args: { title: 'Open this page?', text: 'It leads out of Jian.', action: 'Open', danger: false },
};

export const LongText: Story = {
  args: { title: `Delete ${'a name that goes on '.repeat(6)}?`, text: 'It goes on. '.repeat(40) },
};
