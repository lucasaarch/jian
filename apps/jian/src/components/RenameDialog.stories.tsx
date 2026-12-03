import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { RenameDialog } from './RenameDialog';

const meta = {
  title: 'Components/Rename Dialog',
  component: RenameDialog,
  args: {
    open: true,
    title: 'Rename account',
    name: 'Work key',
    maxLength: 60,
    onRename: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof RenameDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Renames: Story = {
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Name' });
    await expect(field).toHaveValue('Work key');
    await userEvent.clear(field);
    await expect(screen.getByRole('button', { name: 'Rename' })).toBeDisabled();
    await userEvent.type(field, '  Team  {Enter}');
    await expect(args.onRename).toHaveBeenCalledWith('Team');
  },
};

/** The same name is nothing to send. */
export const Unchanged: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    await expect(args.onRename).not.toHaveBeenCalled();
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

export const Unnamed: Story = {
  args: { name: '', placeholder: 'API key' },
  play: async ({ args }) => {
    await expect(await screen.findByRole('button', { name: 'Rename' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};
