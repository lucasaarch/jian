import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { SelectField } from './SelectField';

const meta = {
  title: 'Components/Fields/Select Field',
  component: SelectField,
  args: {
    label: 'Provider',
    value: 'anthropic',
    options: [
      { value: 'anthropic', label: 'Anthropic' },
      { value: 'openai', label: 'OpenAI' },
      { value: 'google', label: 'Google' },
    ],
    onChange: fn(),
  },
  render: function Chosen(args) {
    const [value, setValue] = useState(args.value);
    return (
      <div className="w-80 p-6">
        <SelectField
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
} satisfies Meta<typeof SelectField>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    const field = canvas.getByRole('combobox', { name: 'Provider' });
    await expect(field).toHaveTextContent('Anthropic');
    await userEvent.click(field);
    await userEvent.click(await screen.findByRole('option', { name: 'Google' }));
    await expect(args.onChange).toHaveBeenCalledWith('google');
    await expect(field).toHaveTextContent('Google');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  },
};

export const WithHint: Story = {
  args: { hint: 'Choose the provider that hosts your model.' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('combobox')).toHaveAccessibleDescription(/hosts your model/);
  },
};

export const WithError: Story = { args: { error: 'It does not answer.' } };

export const Disabled: Story = { args: { disabled: true } };
