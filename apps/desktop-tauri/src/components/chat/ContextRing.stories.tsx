import type { ThreadContext } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { ContextRing } from './ContextRing';

const context = (used: number): ThreadContext => ({
  latest: { used, cached: used / 2, limit: 170_000, model: 'claude-opus-next', at: '' },
  totals: {
    calls: 24,
    input: 40_000,
    output: 14_200,
    cacheRead: 900_000,
    cacheWrite: 60_000,
    costMicrousd: 1_234_000,
    unpricedCalls: 0,
  },
});

const meta = {
  title: 'Components/Chat/Context Ring',
  component: ContextRing,
  args: { context: context(64_600), working: false, onSummarize: fn() },
  decorators: [
    (Story) => (
      <div className="px-40 pt-80 pb-4 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ContextRing>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Opens: Story = {
  play: async ({ canvas, args }) => {
    const ring = canvas.getByRole('button', { name: 'Context: 38% full' });
    await userEvent.click(ring);
    const popup = await screen.findByRole('dialog', { name: 'Context' });
    await waitFor(() => expect(screen.getByText('64.6K of 170K tokens')).toBeVisible());
    // It opens to the right of the ring, from its left edge.
    await waitFor(() =>
      expect(popup.getBoundingClientRect().left).toBeCloseTo(ring.getBoundingClientRect().left, 0),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Summarize now' }));
    await expect(args.onSummarize).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(popup).not.toBeInTheDocument());
  },
};

export const NearlyFull: Story = { args: { context: context(163_000) } };

export const Empty: Story = {
  args: { context: { ...context(0), latest: null } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Context: 0% full' })).toBeVisible();
  },
};

/** Before it is known there is nothing in its place, and nothing to press. */
export const NotKnown: Story = {
  args: { context: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button')).toBeNull();
  },
};
