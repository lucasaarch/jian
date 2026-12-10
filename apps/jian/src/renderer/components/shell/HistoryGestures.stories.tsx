import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, waitFor } from 'storybook/test';
import type { DesktopBridge, TrackpadScrollPhase } from '../../../shared/desktop';
import { HistoryGestures } from './HistoryGestures';

const channel = new EventTarget();
const phase = (value: TrackpadScrollPhase) =>
  channel.dispatchEvent(new CustomEvent('scroll-phase', { detail: value }));
const bridge = {
  onTrackpadScrollPhase: (callback) => {
    const listener = (event: Event) => callback((event as CustomEvent<TrackpadScrollPhase>).detail);
    channel.addEventListener('scroll-phase', listener);
    return () => channel.removeEventListener('scroll-phase', listener);
  },
} satisfies Pick<DesktopBridge, 'onTrackpadScrollPhase'>;

const meta = {
  title: 'Components/Shell/History Gestures',
  component: HistoryGestures,
  beforeEach: () => {
    const original = Object.getOwnPropertyDescriptor(window, 'jian');
    Object.defineProperty(window, 'jian', { configurable: true, value: bridge });
    return () => {
      if (original) Object.defineProperty(window, 'jian', original);
      else Reflect.deleteProperty(window, 'jian');
    };
  },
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
    phase('begin');
    fireEvent.wheel(canvas.getByText('Content'), { deltaX: -180, deltaY: 0 });
    phase('end');
    await waitFor(() => expect(args.back).toHaveBeenCalledOnce());
  },
};
export const SwipeForward: Story = {
  play: async ({ canvas, args }) => {
    phase('begin');
    fireEvent.wheel(canvas.getByText('Content'), { deltaX: 180, deltaY: 0 });
    phase('end');
    await waitFor(() => expect(args.forward).toHaveBeenCalledOnce());
  },
};

export const NoForwardHistory: Story = {
  args: { canForward: false },
  play: async ({ canvas, args }) => {
    phase('begin');
    fireEvent.wheel(canvas.getByText('Content'), { deltaX: 180, deltaY: 0 });
    phase('end');
    await expect(args.forward).not.toHaveBeenCalled();
  },
};

export const ReturningToTheEdgeCancels: Story = {
  play: async ({ canvas, args }) => {
    const content = canvas.getByText('Content');
    phase('begin');
    fireEvent.wheel(content, { deltaX: -120, deltaY: 0 });
    fireEvent.wheel(content, { deltaX: 120, deltaY: 0 });
    phase('end');
    await expect(args.back).not.toHaveBeenCalled();
    await expect(args.forward).not.toHaveBeenCalled();
  },
};
