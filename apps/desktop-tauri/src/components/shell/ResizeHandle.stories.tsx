import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, screen, userEvent } from 'storybook/test';
import { ResizeHandle } from './ResizeHandle';

const meta = {
  title: 'Components/Shell/Resize Handle',
  component: ResizeHandle,
  args: {
    label: 'Resize sidebar',
    edge: 'right',
    value: 300,
    min: 256,
    max: 420,
    onResize: fn(),
    onReset: fn(),
  },
  decorators: [
    (Story) => (
      <div className="relative h-64 w-72 border border-glass-edge bg-surface">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ResizeHandle>;

export default meta;
type Story = StoryObj<typeof meta>;

const handle = () => screen.getByRole('separator', { name: 'Resize sidebar' });

export const ByKeys: Story = {
  play: async ({ args }) => {
    handle().focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(args.onResize).toHaveBeenLastCalledWith(332);
    await userEvent.keyboard('{ArrowLeft}');
    await expect(args.onResize).toHaveBeenLastCalledWith(268);
    await fireEvent.doubleClick(handle());
    await expect(args.onReset).toHaveBeenCalledOnce();
  },
};

/** Of the other edge, what widens it is the other way. */
export const LeftEdge: Story = {
  args: { edge: 'left' },
  play: async ({ args }) => {
    handle().focus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect(args.onResize).toHaveBeenLastCalledWith(332);
  },
};

/** Never past what its column may be. */
export const AtItsEnd: Story = {
  args: { value: 410 },
  play: async ({ args }) => {
    handle().focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(args.onResize).toHaveBeenLastCalledWith(420);
  },
};
