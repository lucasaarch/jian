import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { Switch } from './Switch';

const meta = {
  title: 'Components/Switch',
  component: Switch,
  args: { label: 'Proactive', checked: false, onChange: fn() },
  render: function Switched(args) {
    const [checked, setChecked] = useState(args.checked);
    return (
      <div className="p-6">
        <Switch
          {...args}
          checked={checked}
          onChange={(next) => {
            args.onChange(next);
            setChecked(next);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof Switch>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OnAndOff: Story = {
  play: async ({ canvas, args }) => {
    const control = canvas.getByRole('switch', { name: 'Proactive' });
    await expect(control).not.toBeChecked();
    await userEvent.click(control);
    await expect(args.onChange).toHaveBeenLastCalledWith(true);
    await expect(control).toBeChecked();
    control.focus();
    await userEvent.keyboard(' ');
    await expect(args.onChange).toHaveBeenLastCalledWith(false);
  },
};

export const On: Story = { args: { checked: true } };

export const Disabled: Story = {
  args: { checked: true, disabled: true },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('switch'), { pointerEventsCheck: 0 });
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};
