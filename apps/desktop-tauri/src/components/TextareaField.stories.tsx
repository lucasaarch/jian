import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, userEvent } from 'storybook/test';
import { TextareaField } from './TextareaField';

const meta = {
  title: 'Components/Textarea Field',
  component: TextareaField,
  args: { label: 'What to do' },
  decorators: [
    (Story) => (
      <div className="w-96 text-ink">
        <Story />
      </div>
    ),
  ],
  render: (args) => {
    const [value, setValue] = useState('');
    return (
      <TextareaField {...args} value={value} onChange={(event) => setValue(event.target.value)} />
    );
  },
} satisfies Meta<typeof TextareaField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Written: Story = {
  play: async () => {
    const field = screen.getByRole('textbox', { name: 'What to do' });
    await userEvent.type(field, 'One thing{Enter}and another');
    await expect(field).toHaveValue('One thing\nand another');
  },
};

export const WithAHint: Story = {
  args: { hint: 'As short as it can be.' },
  play: async () => {
    await expect(screen.getByRole('textbox')).toHaveAccessibleDescription('As short as it can be.');
  },
};
