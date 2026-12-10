import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn } from 'storybook/test';
import { Composer } from './Composer';

const meta = {
  title: 'Components/Composer',
  component: Composer,
  args: {
    agentName: 'Nora',
    value: '',
    canSend: true,
    working: false,
    canStop: false,
    onChange: fn(),
    onSend: fn(),
    onStop: fn(),
  },
  render: function Example(args) {
    const [value, setValue] = useState(args.value);
    return (
      <div className="w-lg max-w-[calc(100vw-3rem)] bg-canvas">
        <Composer
          {...args}
          value={value}
          onChange={(text) => {
            setValue(text);
            args.onChange(text);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Writing: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    const send = canvas.getByRole('button', { name: 'Send message' });

    await expect(send).toBeDisabled();
    await userEvent.type(field, 'First line{Shift>}{Enter}{/Shift}Second line');
    await expect(args.onSend).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    await expect(args.onSend).toHaveBeenCalledOnce();
    await expect(args.onSend).toHaveBeenCalledWith('First line\nSecond line');
  },
};

export const Working: Story = {
  args: { working: true, canStop: true, onStop: fn() },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Stop Nora' }));
    await expect(args.onStop).toHaveBeenCalledOnce();
  },
};
