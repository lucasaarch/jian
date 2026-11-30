import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { Picker } from './Picker';

const meta = {
  title: 'Components/Picker',
  component: Picker,
  args: {
    label: 'City',
    searchLabel: 'Search cities',
    value: 'lisbon',
    options: [
      { value: 'lisbon', label: 'Lisbon', keywords: 'Portugal' },
      { value: 'sao-paulo', label: 'São Paulo', keywords: 'Brazil' },
      { value: 'kyoto', label: 'Kyoto', keywords: 'Japan', detail: 'Far away' },
    ],
    onChange: fn(),
  },
  render: (args) => {
    const [value, setValue] = useState(args.value);
    return (
      <div className="pt-96">
        <Picker
          {...args}
          value={value}
          onChange={(next) => {
            setValue(next);
            args.onChange(next);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof Picker>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Found without its accent and by what it is kept under, and picked without the mouse. */
export const SearchAndPick: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('combobox', { name: 'City: Lisbon' }));
    const search = await screen.findByRole('combobox', { name: 'Search cities' });
    await waitFor(() => expect(search).toHaveFocus());
    await expect(screen.getByRole('option', { name: /Lisbon/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.type(search, 'nowhere');
    await expect(await screen.findByText('Nothing matches.')).toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, 'sao brazil');
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    await userEvent.keyboard('{Enter}');
    await expect(args.onChange).toHaveBeenCalledWith('sao-paulo');
    await expect(screen.getByRole('combobox', { name: 'City: São Paulo' })).toBeInTheDocument();
  },
};

export const NothingPicked: Story = {
  args: { value: '', placeholder: 'No city yet', notice: 'Some cities could not be read.' },
  play: async () => {
    await userEvent.click(screen.getByRole('combobox', { name: 'City: No city yet' }));
    await expect(await screen.findByText('Some cities could not be read.')).toBeInTheDocument();
  },
};
