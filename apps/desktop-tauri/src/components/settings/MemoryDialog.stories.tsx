import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { MemoryDialog } from './MemoryDialog';

const memory = {
  key: 'office-hours',
  content: 'The office opens at nine.',
  version: 3,
  expiresAt: null,
  origin: { thread: null, kind: 'manual', participants: [] },
  links: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

const meta = {
  title: 'Components/Settings/Memory Dialog',
  component: MemoryDialog,
  args: { open: true, memory: null, busy: false, onSave: fn(), onOpenChange: fn() },
} satisfies Meta<typeof MemoryDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Whatever is typed, its name is one the gateway takes. */
export const Makes: Story = {
  play: async ({ args }) => {
    const save = await screen.findByRole('button', { name: 'Save' });
    const name = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.type(name, 'Café da Manhã!');
    await expect(name).toHaveValue('cafe-da-manha');
    await expect(save).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: 'What it remembers' }), 'At eight.');
    await userEvent.click(save);
    await expect(args.onSave).toHaveBeenCalledWith({
      key: 'cafe-da-manha',
      content: 'At eight.',
      expectedVersion: 0,
    });
  },
};

/** It is written over what was read, and its name stays. */
export const Changes: Story = {
  args: { memory },
  play: async ({ args }) => {
    const save = await screen.findByRole('button', { name: 'Save' });
    await expect(save).toBeDisabled();
    await expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    const field = screen.getByRole('textbox', { name: 'What it remembers' });
    await userEvent.clear(field);
    await expect(save).toBeDisabled();
    await userEvent.type(field, 'At ten.');
    await userEvent.click(save);
    await expect(args.onSave).toHaveBeenCalledWith({
      key: 'office-hours',
      content: 'At ten.',
      expectedVersion: 3,
    });
  },
};

/** One that was not to last is kept once a person wrote in it, and they are told. */
export const NotForLong: Story = {
  args: { memory: { ...memory, expiresAt: '2026-01-03T00:00:00Z' } },
  play: async () => {
    await expect(await screen.findByText(/Changed, it is kept/)).toBeInTheDocument();
  },
};
