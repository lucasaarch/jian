import type { Meta, StoryObj } from '@storybook/react-vite';
import { Check, Pencil, Trash2 } from 'lucide-react';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { ActionMenu } from './ActionMenu';

const use = fn();
const remove = fn();

const meta = {
  title: 'Components/Action Menu',
  component: ActionMenu,
  args: {
    label: 'More about Work key',
    actions: [
      { label: 'Use', icon: Check, onSelect: use },
      { label: 'Rename', icon: Pencil, onSelect: fn() },
      { label: 'Remove', icon: Trash2, danger: true, onSelect: remove },
    ],
  },
  decorators: [
    (Story) => (
      <div className="flex h-56 w-72 justify-end p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ActionMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OpensAndChooses: Story = {
  play: async ({ canvas }) => {
    const trigger = canvas.getByRole('button', { name: 'More about Work key' });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await expect(remove).toHaveBeenCalledOnce();
    await expect(use).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  },
};

export const ByKeyboard: Story = {
  play: async ({ canvas }) => {
    const trigger = canvas.getByRole('button', { name: 'More about Work key' });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const first = await screen.findByRole('menuitem', { name: 'Use' });
    await waitFor(() => expect(first).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await expect(use).toHaveBeenCalledOnce();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

export const Open: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('menu')).toBeVisible());
  },
};
