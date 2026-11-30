import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { Select } from './Select';

const meta = {
  title: 'Components/Select',
  component: Select,
  args: {
    label: 'Rounds',
    value: '12',
    options: [
      { value: '0', label: 'Never' },
      { value: '1', label: 'Every hour' },
      { value: '12', label: 'Every 12 hours' },
      { value: '24', label: 'Every day' },
    ],
    onChange: fn(),
  },
  render: function Chosen(args) {
    const [value, setValue] = useState(args.value);
    return (
      <div className="flex w-80 justify-end p-6 pb-56">
        <Select
          {...args}
          value={value}
          onChange={(next) => {
            args.onChange(next);
            setValue(next);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof Select>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Pill: Story = {
  play: async ({ canvas, args }) => {
    const trigger = canvas.getByRole('combobox', { name: 'Rounds' });
    await userEvent.click(trigger);
    await expect(await screen.findByRole('option', { name: 'Every 12 hours' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.click(screen.getByRole('option', { name: 'Every day' }));
    await expect(args.onChange).toHaveBeenCalledWith('24');
    await expect(trigger).toHaveTextContent('Every day');
  },
};

/** What is picked already is not picked again. */
export const ByKeyboard: Story = {
  play: async ({ canvas, args }) => {
    const trigger = canvas.getByRole('combobox');
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('listbox');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await expect(args.onChange).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('listbox');
    // The keys start from what is picked, once the list is there to say so.
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Every 12 hours' })).toHaveAttribute(
        'data-highlighted',
      ),
    );
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await expect(args.onChange).toHaveBeenCalledWith('24');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('listbox');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  },
};

export const Disabled: Story = { args: { disabled: true } };
