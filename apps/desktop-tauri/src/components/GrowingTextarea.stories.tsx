import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { expect, screen, userEvent } from 'storybook/test';
import { GrowingTextarea } from './GrowingTextarea';

function Written({ value, ...props }: ComponentProps<'textarea'>) {
  const [text, setText] = useState(value);
  return (
    <GrowingTextarea {...props} value={text} onChange={(event) => setText(event.target.value)} />
  );
}

const meta = {
  title: 'Components/Growing Textarea',
  component: GrowingTextarea,
  args: {
    'aria-label': 'Notes',
    value: 'One line',
    className:
      'max-h-32 w-80 resize-none rounded-2xl border border-glass-edge bg-surface p-3 text-sm',
  },
  render: (args) => <Written {...args} />,
} satisfies Meta<typeof GrowingTextarea>;

export default meta;
type Story = StoryObj<typeof meta>;

const field = () => screen.getByRole('textbox', { name: 'Notes' });

/** As tall as what is in it, up to where it scrolls, and back. */
export const Grows: Story = {
  play: async () => {
    const one = field().clientHeight;
    await userEvent.type(field(), '{Enter}two{Enter}three');
    const three = field().clientHeight;
    await expect(three).toBeGreaterThan(one);
    await userEvent.type(field(), '{Enter}'.repeat(12));
    await expect(field().offsetHeight).toBe(128);
    await expect(field().scrollHeight).toBeGreaterThan(field().clientHeight);
    await userEvent.clear(field());
    await expect(field().clientHeight).toBeLessThanOrEqual(one);
  },
};

export const Full: Story = { args: { value: 'A line of it.\n'.repeat(20) } };
