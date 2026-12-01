import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { CopyField } from './CopyField';

const write = fn<(text: string) => Promise<void>>();

const meta = {
  title: 'Components/Copy Field',
  component: CopyField,
  args: { label: 'Token', value: 'token-synthetic-value' },
  decorators: [
    (Story) => (
      <div className="w-96 text-ink">
        <Story />
      </div>
    ),
  ],
  beforeEach: () => {
    write.mockReset();
    write.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write },
    });
    // Back to the browser's own, which is on the prototype.
    return () => Reflect.deleteProperty(navigator, 'clipboard');
  },
} satisfies Meta<typeof CopyField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Copies: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole('button', { name: 'Copy: Token' }));
    await expect(write).toHaveBeenCalledWith(args.value);
    await expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();
  },
};

export const Refused: Story = {
  beforeEach: () => {
    write.mockRejectedValue(new Error('not allowed'));
  },
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Copy: Token' }));
    await expect(await screen.findByText('It could not be copied.')).toBeInTheDocument();
    await expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  },
};

/** What does not fit goes on below, whole. */
export const Long: Story = {
  args: { value: 'token-synthetic-'.repeat(12) },
  play: async ({ canvasElement, args }) => {
    const code = screen.getByText(args.value);
    await expect(code.scrollWidth).toBeLessThanOrEqual(code.clientWidth);
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
  },
};
