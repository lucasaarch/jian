import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import type { ToolUse } from '../../lib/thread';
import { ToolGroup } from './ToolGroup';

const uses = (count: number, last: Partial<ToolUse> = {}): ToolUse[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `call-${at}`,
    name: 'read_file',
    outcome: 'done',
    input: JSON.stringify({ path: `src/file_${at}.rs` }),
    result: 'fn main() {}',
    ms: 400,
    ...(at === count - 1 ? last : {}),
  }));

const meta = {
  title: 'Components/Chat/Tool Group',
  component: ToolGroup,
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl min-w-80 p-6 text-ink sm:w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ToolGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Few: Story = { args: { uses: uses(3) } };

export const ManyOver: Story = {
  args: { uses: uses(8, { outcome: 'failed' }) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText('src/file_0.rs')).toBeNull();
    const all = canvas.getByRole('button', { name: '8 steps 3.2s 1 failed' });
    await userEvent.click(all);
    await expect(await canvas.findByText('src/file_7.rs')).toBeInTheDocument();
  },
};

export const ManyGoingOn: Story = {
  args: { uses: uses(6, { outcome: 'working', result: null }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('src/file_0.rs')).toBeVisible();
  },
};
