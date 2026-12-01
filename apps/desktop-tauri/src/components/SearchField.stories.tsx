import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, userEvent } from 'storybook/test';
import { SearchField } from './SearchField';

const meta = {
  title: 'Components/Search Field',
  component: SearchField,
  args: { label: 'Search memories', value: '', onChange: () => {} },
  decorators: [
    (Story) => (
      <div className="w-96 text-ink">
        <Story />
      </div>
    ),
  ],
  render: (args) => {
    const [value, setValue] = useState(args.value);
    return <SearchField {...args} value={value} onChange={setValue} />;
  },
} satisfies Meta<typeof SearchField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Searches: Story = {
  play: async () => {
    const field = screen.getByRole('searchbox', { name: 'Search memories' });
    await userEvent.type(field, 'coffee');
    await expect(field).toHaveValue('coffee');
  },
};
