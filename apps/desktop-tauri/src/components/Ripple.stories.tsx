import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { expect } from 'storybook/test';
import { Ripple } from './Ripple';

function Pond({ delay }: { delay: number }) {
  const source = useRef<HTMLDivElement>(null);
  return (
    <div className="relative grid h-dvh place-items-center bg-canvas">
      <Ripple source={source} delay={delay} />
      <div ref={source} className="size-32 rounded-full bg-glass-press" />
    </div>
  );
}

const meta = {
  title: 'Components/Ripple',
  component: Ripple,
  args: { source: { current: null }, delay: 0.3 },
  parameters: { layout: 'fullscreen' },
  render: ({ delay }) => <Pond delay={delay} />,
} satisfies Meta<typeof Ripple>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Over everything and in the way of nothing. */
export const FromTheMiddle: Story = {
  play: async ({ canvasElement }) => {
    const over = canvasElement.querySelector('canvas')?.parentElement as HTMLElement;
    await expect(over).toHaveAttribute('aria-hidden', 'true');
    await expect(getComputedStyle(over).pointerEvents).toBe('none');
  },
};
