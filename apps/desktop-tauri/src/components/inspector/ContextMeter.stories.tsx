import type { ThreadContext } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { cost, percent, tokens } from '../../lib/format';
import { ContextMeter } from './ContextMeter';

const context: ThreadContext = {
  latest: {
    used: 61_200,
    cached: 58_000,
    limit: 160_000,
    model: 'claude-opus-next',
    at: '2026-01-01T00:00:00Z',
  },
  totals: {
    calls: 24,
    input: 40_000,
    output: 14_200,
    cacheRead: 900_000,
    cacheWrite: 60_000,
    costMicrousd: 1_234_000,
    unpricedCalls: 0,
  },
};

const meta = {
  title: 'Components/Inspector/Context Meter',
  component: ContextMeter,
  decorators: [
    (Story) => (
      <div className="w-80 p-4 text-ink">
        <Story />
      </div>
    ),
  ],
  args: { context, working: false, onSummarize: fn() },
} satisfies Meta<typeof ContextMeter>;

export default meta;
type Story = StoryObj<typeof meta>;

const value = (canvas: { getByText: (text: string) => HTMLElement }, name: string) =>
  canvas.getByText(name).nextElementSibling?.textContent;

export const PartlyFull: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText('38%')).toBeVisible();
    await expect(canvas.getByText('61.2K of 160K tokens')).toBeVisible();
    await expect(value(canvas, 'Read')).toBe('1M');
    await expect(value(canvas, 'From the cache')).toBe('90%');
    await expect(value(canvas, 'At API prices')).toBe('$1.23');
    await userEvent.click(canvas.getByRole('button', { name: 'Summarize now' }));
    await expect(args.onSummarize).toHaveBeenCalledOnce();
  },
};

/** Of some of the calls the price is not known: the sum is not all of it. */
export const PartlyPriced: Story = {
  args: { context: { ...context, totals: { ...context.totals, unpricedCalls: 3 } } },
  play: async ({ canvas }) => {
    await expect(value(canvas, 'At API prices')).toBe('$1.23 or more');
  },
};

/** With no price at all there is none to show, and nothing costs "$0.00". */
export const Unpriced: Story = {
  args: {
    context: { ...context, totals: { ...context.totals, costMicrousd: 0, unpricedCalls: 24 } },
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText('At API prices')).toBeNull();
  },
};

export const PastItsEnd: Story = {
  args: {
    context: {
      ...context,
      latest: {
        ...context.latest,
        used: 200_000,
        cached: 190_000,
        limit: 160_000,
        model: 'm',
        at: '',
      },
    },
    working: true,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('100%')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Summarize now' })).toBeDisabled();
  },
};

export const NoLimit: Story = {
  args: {
    context: { ...context, latest: { used: 950, cached: 0, limit: null, model: 'm', at: '' } },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('950')).toBeVisible();
    await expect(canvas.queryByRole('meter')).toBeNull();
  },
};

export const NothingYet: Story = {
  args: { context: { ...context, latest: null } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Nothing was said yet.')).toBeVisible();
    await expect(tokens(12_345)).toBe('12.3K');
    await expect(cost(9_000)).toBe('<$0.01');
    await expect(cost(0)).toBe('$0.00');
    await expect(percent(1, 0)).toBe(0);
  },
};
