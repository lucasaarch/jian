import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bot, Search } from 'lucide-react';
import { expect, fn, userEvent } from 'storybook/test';
import { Button } from './Button';
import { EmptyState } from './EmptyState';

const meta = {
  title: 'Components/EmptyState',
  component: EmptyState,
  decorators: [
    (Story) => (
      <div className="grid min-h-72 place-items-center bg-canvas p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

const createAgent = fn();

export const WithAction: Story = {
  args: {
    icon: Bot,
    title: 'No agents yet',
    description: 'Create your first agent to start a conversation.',
    action: (
      <Button type="button" variant="primary" onClick={createAgent}>
        Create agent
      </Button>
    ),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Create agent' }));
    await expect(createAgent).toHaveBeenCalled();
  },
};

export const WithoutAction: Story = {
  tags: ['!test'],
  globals: { theme: 'dark' },
  args: {
    icon: Search,
    title: 'No matching results',
    description: 'Try a different search or clear your filters.',
  },
};
