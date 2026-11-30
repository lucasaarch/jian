import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { account } from '../../storybook/threads';
import { FastToggle } from './FastToggle';

const [base] = account('Claude Opus Next').models;
const model = base && { ...base, fast: true };

const meta = {
  title: 'Components/Chat/Fast Toggle',
  component: FastToggle,
  args: {
    model,
    chosen: { accountId: 'account-1', model: 'claude-opus-next', effort: null, fast: false },
    onChange: fn(),
  },
  render: function Toggled(args) {
    const [fast, setFast] = useState(args.chosen?.fast ?? false);
    return (
      <div className="p-6 text-ink">
        <FastToggle
          {...args}
          chosen={args.chosen && { ...args.chosen, fast }}
          onChange={(next) => {
            args.onChange(next);
            setFast(next);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof FastToggle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OnAndOff: Story = {
  play: async ({ canvas, args }) => {
    const fast = canvas.getByRole('button', { name: 'Fast' });
    await expect(fast).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(fast);
    await expect(args.onChange).toHaveBeenLastCalledWith(true);
    await expect(fast).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(fast);
    await expect(args.onChange).toHaveBeenLastCalledWith(false);
  },
};

export const NoFastMode: Story = {
  args: { model: base },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button')).toBeNull();
  },
};
