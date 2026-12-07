import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, waitFor } from 'storybook/test';
import { HistoryGestures } from './HistoryGestures';

const phase = (value: number) =>
  window.dispatchEvent(new CustomEvent('jian:trackpad-scroll-phase', { detail: value }));

const meta = {
  title: 'Components/Shell/History Gestures',
  component: HistoryGestures,
  args: {
    canBack: true,
    canForward: true,
    back: fn(),
    forward: fn(),
    children: <div className="grid min-h-72 place-items-center text-sm text-muted">Content</div>,
  },
  decorators: [
    (Story) => (
      <div className="h-80 w-full text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof HistoryGestures>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SwipeBack: Story = {
  play: async ({ canvas, args }) => {
    phase(1 << 5);
    fireEvent.wheel(canvas.getByText('Content'), { deltaX: -180, deltaY: 0 });
    phase(1 << 3);
    await waitFor(() => expect(args.back).toHaveBeenCalledOnce());
  },
};
export const SwipeForward: Story = {
  play: async ({ canvas, args }) => {
    phase(1 << 5);
    fireEvent.wheel(canvas.getByText('Content'), { deltaX: 180, deltaY: 0 });
    phase(1 << 3);
    await waitFor(() => expect(args.forward).toHaveBeenCalledOnce());
  },
};

export const NoForwardHistory: Story = {
  args: { canForward: false },
  play: async ({ canvas, args }) => {
    phase(1 << 5);
    fireEvent.wheel(canvas.getByText('Content'), { deltaX: 180, deltaY: 0 });
    phase(1 << 3);
    await expect(args.forward).not.toHaveBeenCalled();
  },
};

export const ReturningToTheEdgeCancels: Story = {
  play: async ({ canvas, args }) => {
    const content = canvas.getByText('Content');
    phase(1 << 5);
    fireEvent.wheel(content, { deltaX: -120, deltaY: 0 });
    fireEvent.wheel(content, { deltaX: 120, deltaY: 0 });
    phase(1 << 3);
    await expect(args.back).not.toHaveBeenCalled();
    await expect(args.forward).not.toHaveBeenCalled();
  },
};
